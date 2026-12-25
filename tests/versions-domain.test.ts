import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Either from "effect/Either";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendReply,
  applyProposalChange,
  changeThreadStatus,
  createThread,
  decideProposal,
  emptySidecar,
  proposeChanges,
} from "../src/modules/comments/index.js";
import { MessageIdSchema } from "../src/modules/comments/schema.js";
import {
  apply,
  type HousePlan,
  type Operation,
} from "../src/modules/plan/index.js";
import { planPathSet } from "../src/modules/projects/index.js";
import {
  listVersionsOnDisk,
  revertVersionOnDisk,
  saveVersionOnDisk,
  showVersionOnDisk,
  VersionsError,
} from "../src/modules/versions/index.js";
import {
  fixedClock,
  groundPlan,
  proposalId,
  threadId,
} from "./comments-fixture.js";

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

const fixedVersionContext = () => {
  let tick = 0;
  return {
    now: () => {
      tick += 1;
      return new Date(Date.UTC(2026, 0, 1) + tick * 1000).toISOString();
    },
    newVersionId: () =>
      `20260101T00000${String(tick)}000Z-version${String(tick)}`,
    newRevertId: () =>
      `20260101T00000${String(tick)}000Z-revert${String(tick)}`,
  };
};

const sha256File = async (path: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

const unwrapEither = <T>(result: Either.Either<T, { message: string }>): T => {
  if (Either.isLeft(result)) throw new Error(result.left.message);
  return result.right;
};

const writePlanContent = async (
  planPath: string,
  plan: HousePlan,
): Promise<void> => {
  await writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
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

const applyRelabel = (plan: HousePlan, label: string): HousePlan => {
  const applied = apply(plan, plan.revision, sofaRelabelOperations(label));
  if ("ok" in applied) throw new Error(applied.error.message);
  return applied;
};

const writeSidecarWithThread = async (
  plan: HousePlan,
  sidecarPath: string,
): Promise<{ sidecar: ReturnType<typeof emptySidecar>; threadId: string }> => {
  const context = fixedClock();
  const created = unwrapEither(
    createThread(
      plan,
      emptySidecar(plan.revision),
      { target: { kind: "plan" }, text: "Review the kitchen" },
      context,
    ),
  );
  const resolved = unwrapEither(
    changeThreadStatus(
      plan,
      created.sidecar,
      { threadId: created.thread.id, action: "resolve", actor: "owner" },
      context,
    ),
  );
  await writeFile(
    sidecarPath,
    `${JSON.stringify(resolved.sidecar, null, 2)}\n`,
    "utf8",
  );
  return { sidecar: resolved.sidecar, threadId: created.thread.id };
};

describe("version snapshots", () => {
  it("saves an immutable snapshot directory with plan copy, empty sidecar and checksummed manifest without touching live files", async () => {
    const directory = await makeTempDirectory("house-plan-versions-save-");
    const planPath = await writePlanFile(directory);
    const paths = planPathSet(planPath);
    const livePlanBefore = await readFile(planPath);

    const saved = await saveVersionOnDisk(
      paths,
      { label: "Before kitchen" },
      fixedVersionContext(),
    );

    expect(saved.id).toBe("20260101T000001000Z-version1");
    expect(saved.versionDir).toBe(join(`${planPath}.versions`, saved.id));
    expect(saved.manifest).toMatchObject({
      schemaVersion: 1,
      id: saved.id,
      label: "Before kitchen",
      createdAt: "2026-01-01T00:00:01.000Z",
      planRevision: groundPlan().revision,
      planFile: "plan.houseplan.json",
      commentsFile: "comments.json",
    });
    expect(saved.manifest.checksums.plan).toMatch(/^[0-9a-f]{64}$/u);
    expect(saved.manifest.checksums.comments).toMatch(/^[0-9a-f]{64}$/u);

    const planCopy = await readFile(
      join(saved.versionDir, "plan.houseplan.json"),
    );
    expect(planCopy.equals(livePlanBefore)).toBe(true);
    const commentsCopy = JSON.parse(
      await readFile(join(saved.versionDir, "comments.json"), "utf8"),
    ) as {
      schemaVersion: number;
      planRevision: number;
      eventSeq: number;
      threads: unknown[];
      events: unknown[];
    };
    expect(commentsCopy).toEqual({
      schemaVersion: 1,
      planRevision: groundPlan().revision,
      eventSeq: 0,
      threads: [],
      events: [],
    });
    const manifestOnDisk = JSON.parse(
      await readFile(join(saved.versionDir, "manifest.json"), "utf8"),
    );
    expect(manifestOnDisk).toEqual(saved.manifest);

    expect((await readFile(planPath)).equals(livePlanBefore)).toBe(true);
    await expect(
      readFile(`${planPath}.comments.json`, "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("copies existing sidecar bytes exactly and records their checksum", async () => {
    const directory = await makeTempDirectory("house-plan-versions-sidecar-");
    const planPath = await writePlanFile(directory);
    const sidecarPath = `${planPath}.comments.json`;
    const sidecarBytes = `${JSON.stringify(
      {
        schemaVersion: 1,
        planRevision: groundPlan().revision,
        eventSeq: 1,
        threads: [],
        events: [],
      },
      null,
      4,
    )}\n`;
    await writeFile(sidecarPath, sidecarBytes, "utf8");
    const paths = planPathSet(planPath);

    const saved = await saveVersionOnDisk(paths, {}, fixedVersionContext());

    expect(
      await readFile(join(saved.versionDir, "comments.json"), "utf8"),
    ).toBe(sidecarBytes);
    expect(saved.manifest.checksums.comments).toBe(
      await sha256File(join(saved.versionDir, "comments.json")),
    );
    expect(saved.manifest.checksums.plan).toBe(
      await sha256File(join(saved.versionDir, "plan.houseplan.json")),
    );
    expect(await readFile(sidecarPath, "utf8")).toBe(sidecarBytes);
  });

  it("lists saved versions newest first and shows a manifest with its path", async () => {
    const directory = await makeTempDirectory("house-plan-versions-list-");
    const planPath = await writePlanFile(directory);
    const paths = planPathSet(planPath);
    const context = fixedVersionContext();
    const first = await saveVersionOnDisk(paths, { label: "one" }, context);
    const second = await saveVersionOnDisk(paths, {}, context);
    const third = await saveVersionOnDisk(paths, { label: "three" }, context);

    const listed = await listVersionsOnDisk(paths);
    expect(listed.versionsDir).toBe(`${planPath}.versions`);
    expect(listed.versions).toEqual([
      {
        id: third.id,
        label: "three",
        createdAt: third.manifest.createdAt,
        planRevision: third.manifest.planRevision,
      },
      {
        id: second.id,
        createdAt: second.manifest.createdAt,
        planRevision: second.manifest.planRevision,
      },
      {
        id: first.id,
        label: "one",
        createdAt: first.manifest.createdAt,
        planRevision: first.manifest.planRevision,
      },
    ]);

    const shown = await showVersionOnDisk(paths, second.id);
    expect(shown).toEqual({
      id: second.id,
      versionsDir: `${planPath}.versions`,
      versionDir: join(`${planPath}.versions`, second.id),
      manifestPath: join(`${planPath}.versions`, second.id, "manifest.json"),
      manifest: second.manifest,
    });
  });

  it("returns empty lists and not_found for missing versions and rejects unsafe ids, empty labels and invalid plans without writing", async () => {
    const directory = await makeTempDirectory("house-plan-versions-boundary-");
    const planPath = await writePlanFile(directory);
    const paths = planPathSet(planPath);

    expect(await listVersionsOnDisk(paths)).toEqual({
      versionsDir: `${planPath}.versions`,
      versions: [],
    });
    await expect(showVersionOnDisk(paths, "missing-version")).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError && cause.type === "not_found",
    );
    await expect(showVersionOnDisk(paths, "../escape")).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError && cause.type === "invalid_input",
    );
    await expect(
      saveVersionOnDisk(paths, { label: "   " }, fixedVersionContext()),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError && cause.type === "invalid_input",
    );

    const invalidPlanPath = join(directory, "invalid.houseplan.json");
    await writeFile(invalidPlanPath, "{ not json", "utf8");
    const invalidPaths = planPathSet(invalidPlanPath);
    await expect(
      saveVersionOnDisk(invalidPaths, {}, fixedVersionContext()),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError && cause.type === "invalid_input",
    );
    expect(await listVersionsOnDisk(invalidPaths)).toEqual({
      versionsDir: `${invalidPlanPath}.versions`,
      versions: [],
    });

    const validationPlanPath = join(directory, "validation.houseplan.json");
    const invalidPlan = groundPlan();
    const firstLevel = invalidPlan.levels[0];
    if (firstLevel === undefined) throw new Error("fixture level missing");
    await writeFile(
      validationPlanPath,
      `${JSON.stringify(
        {
          ...invalidPlan,
          levels: [...invalidPlan.levels, { ...firstLevel }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await expect(
      saveVersionOnDisk(
        planPathSet(validationPlanPath),
        {},
        fixedVersionContext(),
      ),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError &&
        cause.type === "invalid_input" &&
        cause.diagnostics !== undefined &&
        cause.diagnostics.length > 0,
    );
    await expect(
      listVersionsOnDisk(planPathSet(validationPlanPath)),
    ).resolves.toEqual({
      versionsDir: `${validationPlanPath}.versions`,
      versions: [],
    });
  });
});

describe("version revert", () => {
  it("restores snapshot plan content as a forward revision while preserving sidecar bytes and writing a version-store audit note", async () => {
    const directory = await makeTempDirectory("house-plan-versions-revert-");
    const planPath = await writePlanFile(directory);
    const sidecarPath = `${planPath}.comments.json`;
    const paths = planPathSet(planPath);
    const snapshotPlan = groundPlan();
    const { threadId: snapshotThreadId } = await writeSidecarWithThread(
      snapshotPlan,
      sidecarPath,
    );
    const saved = await saveVersionOnDisk(
      paths,
      { label: "Baseline" },
      fixedVersionContext(),
    );

    const changedPlan = applyRelabel(snapshotPlan, "Sectional sofa");
    expect(changedPlan.revision).toBe(snapshotPlan.revision + 1);
    await writePlanContent(planPath, changedPlan);
    const liveSidecar = JSON.parse(
      await readFile(sidecarPath, "utf8"),
    ) as ReturnType<typeof emptySidecar>;
    const liveClock = {
      now: () => "2026-01-02T00:00:00.000Z",
      newThreadId: () => threadId("live-unused-thread"),
      newProposalId: () => proposalId("live-unused-proposal"),
      newMessageId: () => MessageIdSchema.make("live-msg-1"),
    };
    const replied = unwrapEither(
      appendReply(
        changedPlan,
        liveSidecar,
        {
          threadId: snapshotThreadId,
          author: "agent",
          text: "Live kitchen note",
        },
        liveClock,
      ),
    );
    await writeFile(
      sidecarPath,
      `${JSON.stringify(replied.sidecar, null, 2)}\n`,
      "utf8",
    );
    const livePlanBeforeRevert = await readFile(planPath);
    const sidecarBeforeRevert = await readFile(sidecarPath);
    const revertContext = {
      now: () => "2026-02-01T00:00:00.000Z",
      newVersionId: () => "unused-version-id",
      newRevertId: () => "20260201T000000000Z-revert0",
    };

    const reverted = await revertVersionOnDisk(
      paths,
      { versionId: saved.id, expectedRevision: changedPlan.revision },
      revertContext,
    );

    expect(reverted).toMatchObject({
      versionId: saved.id,
      fromRevision: changedPlan.revision,
      toRevision: changedPlan.revision + 1,
      planRevision: changedPlan.revision + 1,
      planPath,
      versionDir: saved.versionDir,
    });
    expect(reverted.auditNote).toEqual({
      schemaVersion: 1,
      id: "20260201T000000000Z-revert0",
      type: "version.reverted",
      versionId: saved.id,
      fromRevision: changedPlan.revision,
      toRevision: changedPlan.revision + 1,
      createdAt: "2026-02-01T00:00:00.000Z",
      planSha256: await sha256File(planPath),
    });
    expect(reverted.auditNotePath).toBe(
      join(
        `${planPath}.versions`,
        "reverts",
        "20260201T000000000Z-revert0.json",
      ),
    );
    expect(JSON.parse(await readFile(reverted.auditNotePath, "utf8"))).toEqual(
      reverted.auditNote,
    );

    const restoredPlan = JSON.parse(
      await readFile(planPath, "utf8"),
    ) as HousePlan;
    expect(restoredPlan.revision).toBe(changedPlan.revision + 1);
    expect(restoredPlan.storeys[0]?.objects[0]?.label).toBe("Sofa");
    expect((await readFile(sidecarPath)).equals(sidecarBeforeRevert)).toBe(
      true,
    );
    expect(
      await readFile(join(saved.versionDir, "comments.json"), "utf8"),
    ).toContain("Review the kitchen");
    expect(await readFile(sidecarPath, "utf8")).toContain("Live kitchen note");

    const planAfterRevert = await readFile(planPath);
    await expect(
      revertVersionOnDisk(
        paths,
        { versionId: saved.id, expectedRevision: changedPlan.revision },
        revertContext,
      ),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError && cause.type === "revision_conflict",
    );
    expect((await readFile(planPath)).equals(planAfterRevert)).toBe(true);
    expect((await readFile(sidecarPath)).equals(sidecarBeforeRevert)).toBe(
      true,
    );
    expect(livePlanBeforeRevert.equals(planAfterRevert)).toBe(false);
  });

  it("refuses stale revisions, unknown versions, tampered or corrupt snapshots and pending/approved proposals without writing", async () => {
    const directory = await makeTempDirectory("house-plan-versions-guards-");
    const planPath = await writePlanFile(directory);
    const sidecarPath = `${planPath}.comments.json`;
    const paths = planPathSet(planPath);
    const snapshotPlan = groundPlan();
    const saved = await saveVersionOnDisk(paths, {}, fixedVersionContext());
    const livePlan = await readFile(planPath);
    const revertContext = {
      now: () => "2026-03-01T00:00:00.000Z",
      newVersionId: () => "unused-version-id",
      newRevertId: () => "20260301T000000000Z-revert0",
    };

    await expect(
      revertVersionOnDisk(
        paths,
        { versionId: "missing-version", expectedRevision: 1 },
        revertContext,
      ),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError && cause.type === "not_found",
    );
    await expect(
      revertVersionOnDisk(
        paths,
        { versionId: saved.id, expectedRevision: 0 },
        revertContext,
      ),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError && cause.type === "revision_conflict",
    );

    const snapshotPlanPath = join(saved.versionDir, "plan.houseplan.json");
    const originalSnapshotPlan = await readFile(snapshotPlanPath, "utf8");
    await writeFile(snapshotPlanPath, `${originalSnapshotPlan} `, "utf8");
    await expect(
      revertVersionOnDisk(
        paths,
        { versionId: saved.id, expectedRevision: 1 },
        revertContext,
      ),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError &&
        cause.type === "invalid_input" &&
        cause.message.includes("checksum mismatch"),
    );
    await writeFile(snapshotPlanPath, originalSnapshotPlan, "utf8");

    const corruptPlan = "{}\n";
    await writeFile(snapshotPlanPath, corruptPlan, "utf8");
    const manifestPath = join(saved.versionDir, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      checksums: { plan: string; comments: string };
    };
    manifest.checksums.plan = createHash("sha256")
      .update(corruptPlan)
      .digest("hex");
    await writeFile(
      manifestPath,
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
    await expect(
      revertVersionOnDisk(
        paths,
        { versionId: saved.id, expectedRevision: 1 },
        revertContext,
      ),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError && cause.type === "invalid_input",
    );
    await writeFile(snapshotPlanPath, originalSnapshotPlan, "utf8");
    const originalManifest = JSON.parse(
      await readFile(manifestPath, "utf8"),
    ) as { checksums: { plan: string; comments: string } };
    originalManifest.checksums.plan = createHash("sha256")
      .update(originalSnapshotPlan)
      .digest("hex");
    await writeFile(
      manifestPath,
      `${JSON.stringify(originalManifest, null, 2)}\n`,
      "utf8",
    );
    expect((await readFile(planPath)).equals(livePlan)).toBe(true);

    const invalidPlan = structuredClone(snapshotPlan);
    const firstLevel = invalidPlan.levels[0];
    if (firstLevel === undefined) throw new Error("fixture level missing");
    const invalidPlanWithDuplicate = {
      ...invalidPlan,
      levels: [...invalidPlan.levels, { ...firstLevel }],
    };
    const invalidBytes = `${JSON.stringify(invalidPlanWithDuplicate, null, 2)}\n`;
    await writeFile(snapshotPlanPath, invalidBytes, "utf8");
    const validationManifest = JSON.parse(
      await readFile(manifestPath, "utf8"),
    ) as { checksums: { plan: string; comments: string } };
    validationManifest.checksums.plan = createHash("sha256")
      .update(invalidBytes)
      .digest("hex");
    await writeFile(
      manifestPath,
      `${JSON.stringify(validationManifest, null, 2)}\n`,
      "utf8",
    );
    await expect(
      revertVersionOnDisk(
        paths,
        { versionId: saved.id, expectedRevision: 1 },
        revertContext,
      ),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError &&
        cause.type === "invalid_input" &&
        cause.diagnostics !== undefined &&
        cause.diagnostics.length > 0,
    );
    await writeFile(snapshotPlanPath, originalSnapshotPlan, "utf8");
    await writeFile(
      manifestPath,
      `${JSON.stringify(originalManifest, null, 2)}\n`,
      "utf8",
    );

    const context = fixedClock();
    const created = unwrapEither(
      createThread(
        snapshotPlan,
        emptySidecar(snapshotPlan.revision),
        { target: { kind: "plan" }, text: "Kitchen change" },
        context,
      ),
    );
    const proposed = unwrapEither(
      proposeChanges(
        snapshotPlan,
        created.sidecar,
        {
          threadId: created.thread.id,
          rawOperations: sofaRelabelOperations("Proposed sofa"),
          expectedRevision: snapshotPlan.revision,
          message: "Change the sofa",
        },
        context,
      ),
    );
    const writeSidecar = async (sidecar: typeof proposed.sidecar) =>
      writeFile(sidecarPath, `${JSON.stringify(sidecar, null, 2)}\n`, "utf8");
    await writeSidecar(proposed.sidecar);
    const pendingBytes = await readFile(sidecarPath);
    await expect(
      revertVersionOnDisk(
        paths,
        { versionId: saved.id, expectedRevision: 1 },
        revertContext,
      ),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError &&
        cause.type === "invalid_input" &&
        cause.message.includes("pending proposal"),
    );
    expect((await readFile(sidecarPath)).equals(pendingBytes)).toBe(true);
    expect((await readFile(planPath)).equals(livePlan)).toBe(true);

    const approved = unwrapEither(
      decideProposal(
        snapshotPlan,
        proposed.sidecar,
        { threadId: created.thread.id, decision: "approve", actor: "owner" },
        context,
      ),
    );
    await writeSidecar(approved.sidecar);
    const approvedBytes = await readFile(sidecarPath);
    await expect(
      revertVersionOnDisk(
        paths,
        { versionId: saved.id, expectedRevision: 1 },
        revertContext,
      ),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError &&
        cause.type === "invalid_input" &&
        cause.message.includes("approved proposal"),
    );
    expect((await readFile(sidecarPath)).equals(approvedBytes)).toBe(true);
    expect((await readFile(planPath)).equals(livePlan)).toBe(true);
    await expect(
      readFile(join(`${planPath}.versions`, "reverts"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });

    await writeFile(sidecarPath, "{ not json", "utf8");
    await expect(
      revertVersionOnDisk(
        paths,
        { versionId: saved.id, expectedRevision: 1 },
        revertContext,
      ),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof VersionsError && cause.type === "invalid_input",
    );
    expect((await readFile(planPath)).equals(livePlan)).toBe(true);
  });

  it("allows revert after proposals are rejected, superseded or applied, and still advances the revision for identical content", async () => {
    const directory = await makeTempDirectory("house-plan-versions-resolved-");
    const planPath = await writePlanFile(directory);
    const sidecarPath = `${planPath}.comments.json`;
    const paths = planPathSet(planPath);
    const plan = groundPlan();
    const context = fixedClock();
    const snapshot = await saveVersionOnDisk(paths, {}, fixedVersionContext());
    const created = unwrapEither(
      createThread(
        plan,
        emptySidecar(plan.revision),
        { target: { kind: "plan" }, text: "Change sofa" },
        context,
      ),
    );
    const firstProposal = unwrapEither(
      proposeChanges(
        plan,
        created.sidecar,
        {
          threadId: created.thread.id,
          rawOperations: sofaRelabelOperations("First sofa"),
          expectedRevision: plan.revision,
          message: "First proposal",
        },
        context,
      ),
    );
    const secondProposal = unwrapEither(
      proposeChanges(
        plan,
        firstProposal.sidecar,
        {
          threadId: created.thread.id,
          rawOperations: sofaRelabelOperations("Second sofa"),
          expectedRevision: plan.revision,
          message: "Second proposal",
        },
        context,
      ),
    );
    const rejectedSecond = unwrapEither(
      decideProposal(
        plan,
        secondProposal.sidecar,
        { threadId: created.thread.id, decision: "reject", actor: "owner" },
        context,
      ),
    );
    await writeFile(
      sidecarPath,
      `${JSON.stringify(rejectedSecond.sidecar, null, 2)}\n`,
      "utf8",
    );
    const sidecarBefore = await readFile(sidecarPath);
    const reverted = await revertVersionOnDisk(
      paths,
      { versionId: snapshot.id, expectedRevision: plan.revision },
      {
        now: () => "2026-03-02T00:00:00.000Z",
        newVersionId: () => "unused-version-id",
        newRevertId: () => "20260302T000000000Z-revert1",
      },
    );
    expect(reverted.fromRevision).toBe(plan.revision);
    expect(reverted.toRevision).toBe(plan.revision + 1);
    const restored = JSON.parse(await readFile(planPath, "utf8")) as HousePlan;
    expect(restored.revision).toBe(plan.revision + 1);
    expect((await readFile(sidecarPath)).equals(sidecarBefore)).toBe(true);

    const freshDirectory = await makeTempDirectory(
      "house-plan-versions-applied-",
    );
    const freshPlanPath = await writePlanFile(freshDirectory);
    const freshSidecarPath = `${freshPlanPath}.comments.json`;
    const freshPaths = planPathSet(freshPlanPath);
    const freshPlan = groundPlan();
    const freshSnapshot = await saveVersionOnDisk(
      freshPaths,
      {},
      fixedVersionContext(),
    );
    const freshContext = fixedClock();
    const freshThread = unwrapEither(
      createThread(
        freshPlan,
        emptySidecar(freshPlan.revision),
        { target: { kind: "plan" }, text: "Apply sofa" },
        freshContext,
      ),
    );
    const freshProposal = unwrapEither(
      proposeChanges(
        freshPlan,
        freshThread.sidecar,
        {
          threadId: freshThread.thread.id,
          rawOperations: sofaRelabelOperations("Applied sofa"),
          expectedRevision: freshPlan.revision,
          message: "Apply sofa",
        },
        freshContext,
      ),
    );
    const freshApproved = unwrapEither(
      decideProposal(
        freshPlan,
        freshProposal.sidecar,
        {
          threadId: freshThread.thread.id,
          decision: "approve",
          actor: "owner",
        },
        freshContext,
      ),
    );
    const applied = unwrapEither(
      applyProposalChange(
        freshPlan,
        freshApproved.sidecar,
        {
          threadId: freshThread.thread.id,
          expectedRevision: freshPlan.revision,
        },
        freshContext,
      ),
    );
    await writePlanContent(freshPlanPath, applied.plan);
    await writeFile(
      freshSidecarPath,
      `${JSON.stringify(applied.sidecar, null, 2)}\n`,
      "utf8",
    );
    const freshSidecarBefore = await readFile(freshSidecarPath);
    const freshReverted = await revertVersionOnDisk(
      freshPaths,
      { versionId: freshSnapshot.id, expectedRevision: applied.plan.revision },
      {
        now: () => "2026-03-03T00:00:00.000Z",
        newVersionId: () => "unused-version-id",
        newRevertId: () => "20260303T000000000Z-revert2",
      },
    );
    expect(freshReverted.fromRevision).toBe(applied.plan.revision);
    expect(freshReverted.toRevision).toBe(applied.plan.revision + 1);
    expect((await readFile(freshSidecarPath)).equals(freshSidecarBefore)).toBe(
      true,
    );
    const freshRestored = JSON.parse(
      await readFile(freshPlanPath, "utf8"),
    ) as HousePlan;
    expect(freshRestored.storeys[0]?.objects[0]?.label).toBe("Sofa");
  });

  it("reports recovery guidance naming the new revision when the audit note cannot be written after the plan write", async () => {
    const directory = await makeTempDirectory(
      "house-plan-versions-audit-fail-",
    );
    const planPath = await writePlanFile(directory);
    const sidecarPath = `${planPath}.comments.json`;
    const paths = planPathSet(planPath);
    const snapshotPlan = groundPlan();
    const saved = await saveVersionOnDisk(paths, {}, fixedVersionContext());
    const changedPlan = applyRelabel(snapshotPlan, "Changed sofa");
    await writePlanContent(planPath, changedPlan);
    await writeFile(
      sidecarPath,
      `${JSON.stringify(emptySidecar(changedPlan.revision), null, 2)}\n`,
      "utf8",
    );
    const sidecarBefore = await readFile(sidecarPath);
    await writeFile(
      join(`${planPath}.versions`, "reverts"),
      "blocking directory creation\n",
      "utf8",
    );

    let failure: unknown;
    try {
      await revertVersionOnDisk(
        paths,
        { versionId: saved.id, expectedRevision: changedPlan.revision },
        {
          now: () => "2026-03-04T00:00:00.000Z",
          newVersionId: () => "unused-version-id",
          newRevertId: () => "20260304T000000000Z-revert3",
        },
      );
    } catch (cause) {
      failure = cause;
    }
    expect(failure).toBeInstanceOf(VersionsError);
    const error = failure as VersionsError;
    expect(error.type).toBe("internal");
    expect(error.message).toContain(`revision ${changedPlan.revision + 1}`);
    expect(error.message).toContain("audit note");
    expect(error.hint).toContain("Recovery");
    expect(error.hint).toContain(`revision ${changedPlan.revision + 1}`);
    expect(error.hint).not.toContain("atomic");
    expect(error.message).not.toContain("no plan, sidecar or version changes");
    expect(error.hint).not.toContain("no plan or sidecar changes were made");

    const restored = JSON.parse(await readFile(planPath, "utf8")) as HousePlan;
    expect(restored.revision).toBe(changedPlan.revision + 1);
    expect(restored.storeys[0]?.objects[0]?.label).toBe("Sofa");
    expect((await readFile(sidecarPath)).equals(sidecarBefore)).toBe(true);
  });
});
