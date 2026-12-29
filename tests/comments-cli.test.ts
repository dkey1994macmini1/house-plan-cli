import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  commentEventTypes,
  commentsPathsFor,
  WatcherRegistration,
} from "../src/modules/comments/index.js";
import { groundOperations, twoStoreyOperations } from "./comments-fixture.js";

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
      timeout: 10000,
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
  timeoutMs = 5000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
  throw new Error("Timed out waiting for test condition");
};

const makePlan = async (
  operations: unknown[],
  directory: string,
): Promise<{
  planPath: string;
  levelIds: Record<string, string>;
  roomId: string;
}> => {
  const planPath = join(directory, "plan.houseplan.json");
  const opsPath = join(directory, "ops.json");
  await writeFile(opsPath, JSON.stringify(operations), "utf8");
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
    levels: Array<{ id: string; name: string }>;
    storeys: Array<{ levelId: string; rooms: Array<{ id: string }> }>;
  };
  const levelIds: Record<string, string> = {};
  for (const level of plan.levels) levelIds[level.name] = level.id;
  const groundStorey = plan.storeys.find(
    (storey) => storey.levelId === levelIds.ground,
  );
  return { planPath, levelIds, roomId: groundStorey?.rooms[0]?.id ?? "" };
};

const exportAreaThread = async (
  directory: string,
  planPath: string,
  levelId: string,
  roomId: string,
): Promise<string> => {
  const plan = JSON.parse(await readFile(planPath, "utf8")) as {
    revision: number;
  };
  const exportPath = join(directory, "export.json");
  await writeFile(
    exportPath,
    JSON.stringify({
      schemaVersion: 1,
      threads: [
        {
          id: "thread-1",
          status: "open",
          target: {
            kind: "area",
            levelId,
            boundsCm: { x: 100, y: 100, width: 300, height: 200 },
            elements: [
              { kind: "room", id: roomId, lastSeenName: "Old living" },
            ],
          },
          messages: [
            {
              id: "msg-1",
              author: "owner",
              createdAt: "2026-01-01T00:00:00.000Z",
              text: "Please change the sofa",
            },
          ],
          proposals: [],
          planRevision: plan.revision,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    }),
    "utf8",
  );
  return exportPath;
};

const sofaOpsPath = async (
  directory: string,
  label: string,
): Promise<string> => {
  const path = join(directory, `ops-${label.replace(/\W+/g, "-")}.json`);
  await writeFile(
    path,
    JSON.stringify([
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
    ]),
    "utf8",
  );
  return path;
};

const pngDimensions = (bytes: Buffer) => ({
  magic: bytes.subarray(0, 8).toString("hex"),
  width: bytes.readUInt32BE(16),
  height: bytes.readUInt32BE(20),
});

beforeAll(async () => {
  await execFileAsync("pnpm", ["build"], { cwd: root });
});

describe("render --format html CLI", () => {
  it("renders multi-storey HTML by default, single-level with --level and protects inputs", async () => {
    const directory = await makeTempDirectory("house-plan-cli-html-");
    const { planPath } = await makePlan(twoStoreyOperations(), directory);
    const outPath = join(directory, "plan.html");
    const rendered = await runCli(
      "render",
      "--plan",
      planPath,
      "--format",
      "html",
      "--out",
      outPath,
    );
    const data = parseOk<{
      path: string;
      format: string;
      levels: string[];
      sidecar: string;
    }>(rendered, "render html");
    expect(data).toMatchObject({
      path: outPath,
      format: "html",
      levels: ["ground", "upper"],
    });
    const html = await readFile(outPath, "utf8");
    expect(html).toContain('<html lang="en" data-house-plan-viewer="1">');
    expect(html).toContain("<svg");
    expect(html).toContain('id="level-pill"');
    expect(html).toContain('class="float-title"');
    expect(html).toContain("ground · rev 1");
    expect(html).not.toContain("Rewizja 1");
    expect(html).toContain("--bg:#F5F3EF");
    expect(html.match(/class="level-view"/g)).toHaveLength(2);
    expect(html).toContain('id="view-2d"');
    expect(html).toContain('id="view-3d"');
    expect(html).toMatch(/id="cutaway-toggle"[^>]*hidden/);
    expect(html).toContain('id="viewer-3d"');
    expect(html).toContain('"scene3d"');
    expect(html).toContain('"wallPieces"');
    expect(html).toContain("HousePlanViewer3d");
    expect(html).not.toContain("https://");
    expect(html).not.toContain("innerHTML");
    expect(html.match(/<script\b/g)).toHaveLength(2);

    const singlePath = join(directory, "upper.html");
    const single = await runCli(
      "render",
      "--plan",
      planPath,
      "--format",
      "html",
      "--level",
      "upper",
      "--out",
      singlePath,
    );
    const singleData = parseOk<{ levels: string[]; level: string }>(
      single,
      "render html single",
    );
    expect(singleData).toMatchObject({ levels: ["upper"], level: "upper" });
    const singleHtml = await readFile(singlePath, "utf8");
    expect(singleHtml.match(/class="level-view"/g)).toHaveLength(1);
    expect(singleHtml).toContain('id="view-2d"');
    expect(singleHtml).toContain('id="view-3d"');
    expect(singleHtml).toContain('"scene3d"');
    expect(singleHtml).toContain('"levelName":"upper"');

    const planBefore = await readFile(planPath, "utf8");
    const badArgs: Array<[string, string[]]> = [
      ["width", ["--width", "1200"]],
      ["all-levels", ["--all-levels"]],
      ["visualize-out", ["--visualize-out", join(directory, "viz.svg")]],
    ];
    for (const [label, flags] of badArgs) {
      const result = await runCli(
        "render",
        "--plan",
        planPath,
        "--format",
        "html",
        "--out",
        join(directory, `never-${label}.html`),
        ...flags,
      );
      expect(parseError(result, label).status, label).toBe(2);
      expect(existsSync(join(directory, `never-${label}.html`)), label).toBe(
        false,
      );
    }

    const overPlan = await runCli(
      "render",
      "--plan",
      planPath,
      "--format",
      "html",
      "--out",
      planPath,
      "--overwrite",
    );
    expect(parseError(overPlan, "protect plan").status).toBe(2);
    expect(await readFile(planPath, "utf8")).toBe(planBefore);

    const overSidecar = await runCli(
      "render",
      "--plan",
      planPath,
      "--format",
      "html",
      "--out",
      `${planPath}.comments.json`,
      "--overwrite",
    );
    expect(parseError(overSidecar, "protect sidecar").status).toBe(2);

    const existingAgain = await runCli(
      "render",
      "--plan",
      planPath,
      "--format",
      "html",
      "--out",
      outPath,
    );
    expect(parseError(existingAgain, "existing output").status).toBe(2);
    const overwritten = await runCli(
      "render",
      "--plan",
      planPath,
      "--format",
      "html",
      "--out",
      outPath,
      "--overwrite",
    );
    expect(parseOk<{ path: string }>(overwritten, "overwrite").path).toBe(
      outPath,
    );
  }, 20000);

  it("loads existing sidecar comments into rendered HTML automatically", async () => {
    const directory = await makeTempDirectory("house-plan-cli-html-sidecar-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    expect(
      (
        await runCli(
          "comments",
          "import",
          "--plan",
          planPath,
          "--input",
          exportPath,
        )
      ).status,
    ).toBe(0);
    const outPath = join(directory, "with-comments.html");
    const result = await runCli(
      "render",
      "--plan",
      planPath,
      "--format",
      "html",
      "--out",
      outPath,
    );
    const data = parseOk<{ threads: number; sidecar: string }>(
      result,
      "render with sidecar",
    );
    expect(data.threads).toBe(1);
    expect(data.sidecar).toBe(`${planPath}.comments.json`);
    const html = await readFile(outPath, "utf8");
    expect(html).toContain("Please change the sofa");
    expect(html).toContain('id="house-plan-state"');
  });
});

describe("comments CLI end-to-end", () => {
  it("imports a plan-wide thread and previews proposals on every storey", async () => {
    const directory = await makeTempDirectory("house-plan-cli-plan-note-");
    const { planPath } = await makePlan(twoStoreyOperations(), directory);
    const planBefore = await readFile(planPath, "utf8");
    const threadId = "plan-thread";
    const timestamp = "2026-01-01T00:00:00.000Z";
    const exported = join(directory, "plan-note.json");
    await writeFile(
      exported,
      JSON.stringify({
        schemaVersion: 1,
        threads: [
          {
            id: threadId,
            target: { kind: "plan" },
            status: "open",
            messages: [
              {
                id: "plan-message",
                author: "owner",
                createdAt: timestamp,
                text: "Whole plan review",
              },
            ],
            proposals: [],
            planRevision: 1,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
      }),
    );
    const importArgs = [
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exported,
    ];
    const imported = parseOk<{ threads: unknown[] }>(
      await runCli(...importArgs),
      "import plan note",
    );
    expect(imported.threads).toEqual([
      expect.objectContaining({ id: threadId, target: { kind: "plan" } }),
    ]);
    const repeated = parseOk<{ summary: { threadsAdded: number } }>(
      await runCli(...importArgs),
      "repeat plan note import",
    );
    expect(repeated.summary.threadsAdded).toBe(0);
    const context = parseError(
      await runCli(
        "comments",
        "context",
        "--plan",
        planPath,
        "--thread",
        threadId,
      ),
      "plan context",
    );
    expect(context).toMatchObject({
      status: 2,
      error: {
        type: "invalid_input",
        hint: expect.stringContaining("comments list"),
      },
    });

    const opsPath = await sofaOpsPath(directory, "Plan-wide proposal");
    const proposal = parseOk<{
      previewPaths: string[];
      previewFiles: string[];
    }>(
      await runCli(
        "comments",
        "propose",
        "--plan",
        planPath,
        "--thread",
        threadId,
        "--input",
        opsPath,
        "--expected-revision",
        "1",
        "--message",
        "Review the sofa on the ground level",
      ),
      "plan-wide proposal",
    );
    expect(new Set(proposal.previewPaths).size).toBe(2);
    for (const previewPath of proposal.previewPaths)
      expect(previewPath).toMatch(
        /^proposal-level-[A-Za-z0-9_-]+-[a-f0-9]{8}\.png$/u,
      );
    expect(proposal.previewFiles).toHaveLength(2);
    for (const file of proposal.previewFiles)
      expect(pngDimensions(await readFile(file)).magic).toBe(
        "89504e470d0a1a0a",
      );
    expect(await readFile(planPath, "utf8")).toBe(planBefore);
  });

  it("import → context → reply → propose → approve → apply-proposal → resolve", async () => {
    const directory = await makeTempDirectory("house-plan-cli-comments-e2e-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    const imported = parseOk<{
      summary: { threadsAdded: number; messagesAdded: number };
      eventSeq: number;
    }>(
      await runCli(
        "comments",
        "import",
        "--plan",
        planPath,
        "--input",
        exportPath,
      ),
      "import",
    );
    expect(imported.summary).toMatchObject({
      threadsAdded: 1,
      messagesAdded: 1,
    });
    expect(imported.eventSeq).toBe(1);
    const reimported = parseOk<{
      summary: { threadsAdded: number; messagesAdded: number };
    }>(
      await runCli(
        "comments",
        "import",
        "--plan",
        planPath,
        "--input",
        exportPath,
      ),
      "reimport",
    );
    expect(reimported.summary).toMatchObject({
      threadsAdded: 0,
      messagesAdded: 0,
    });

    const listed = parseOk<{
      threads: Array<{
        id: string;
        status: string;
        target: {
          kind: string;
          elements?: Array<{
            lastSeenName: string;
            currentName: string | null;
            orphaned: boolean;
          }>;
          currentElements?: Array<{ kind: string; name: string }>;
        };
      }>;
    }>(await runCli("comments", "list", "--plan", planPath), "list");
    expect(listed.threads[0]?.id).toBe("thread-1");
    const target = listed.threads[0]?.target;
    expect(target?.kind).toBe("area");
    if (target?.kind === "area") {
      expect(target.elements?.[0]).toMatchObject({
        lastSeenName: "Old living",
        currentName: "living",
        orphaned: false,
      });
      expect(
        target.currentElements?.some((element) => element.name === "living"),
      ).toBe(true);
    }

    const context = parseOk<{
      pngPath: string;
      pngFile: string;
      pngWidth: number;
      pngHeight: number;
      elements: unknown[];
      currentElements: unknown[];
      messages: Array<{ text: string }>;
    }>(
      await runCli(
        "comments",
        "context",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
      ),
      "context",
    );
    expect(context.pngWidth).toBe(1200);
    expect(context.pngHeight).toBeGreaterThan(0);
    expect(context.pngFile).toMatch(/^context-thread-1-[a-f0-9]{8}\.png$/);
    expect(existsSync(context.pngPath)).toBe(true);
    expect(context.elements.length).toBeGreaterThan(0);
    expect(context.currentElements.length).toBeGreaterThan(0);
    expect(context.messages[0]?.text).toBe("Please change the sofa");
    const contextPng = pngDimensions(await readFile(context.pngPath));
    expect(contextPng).toMatchObject({
      magic: "89504e470d0a1a0a",
      width: 1200,
    });

    const replied = parseOk<{
      thread: { id: string; status: string; messageCount: number };
      message: { text: string; author: string };
      event: { type: string };
    }>(
      await runCli(
        "comments",
        "reply",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
        "--message",
        "Sure, here is a proposal",
      ),
      "reply",
    );
    expect(replied.event.type).toBe("thread.replied");
    expect(replied.thread).toMatchObject({
      id: "thread-1",
      status: "open",
      messageCount: 2,
    });
    expect(replied.message).toMatchObject({
      author: "agent",
      text: "Sure, here is a proposal",
    });

    const opsPath = await sofaOpsPath(directory, "Sofa v2");
    const planBeforePropose = await readFile(planPath, "utf8");
    const proposed = parseOk<{
      proposal: { id: string; status: string; baseRevision: number };
      previewPaths: string[];
      previewFiles: string[];
      thread: { status: string };
    }>(
      await runCli(
        "comments",
        "propose",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
        "--input",
        opsPath,
        "--expected-revision",
        "1",
        "--message",
        "Propose a bigger sofa",
      ),
      "propose",
    );
    expect(proposed.proposal).toMatchObject({
      status: "pending",
      baseRevision: 1,
    });
    expect(proposed.thread.status).toBe("waiting_approval");
    expect(proposed.previewPaths).toHaveLength(2);
    for (const previewPath of proposed.previewPaths)
      expect(previewPath).toMatch(
        /^proposal-(level|area)-[A-Za-z0-9_-]+-[a-f0-9]{8}\.png$/u,
      );
    for (const file of proposed.previewFiles) {
      expect(existsSync(file)).toBe(true);
      expect(pngDimensions(await readFile(file)).magic).toBe(
        "89504e470d0a1a0a",
      );
    }
    expect(await readFile(planPath, "utf8")).toBe(planBeforePropose);

    const beforeApproval = await runCli(
      "comments",
      "apply-proposal",
      "--plan",
      planPath,
      "--thread",
      "thread-1",
      "--expected-revision",
      "1",
    );
    expect(parseError(beforeApproval, "apply before approval").error.type).toBe(
      "invalid_input",
    );
    expect(parseError(beforeApproval, "apply before approval").status).toBe(2);

    const approved = parseOk<{
      proposal: { status: string };
      idempotent: boolean;
    }>(
      await runCli(
        "comments",
        "approve",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
      ),
      "approve",
    );
    expect(approved.proposal.status).toBe("approved");
    expect(approved.idempotent).toBe(false);
    const duplicateApprove = parseOk<{
      idempotent: boolean;
      proposal: { status: string };
    }>(
      await runCli(
        "comments",
        "approve",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
      ),
      "approve duplicate",
    );
    expect(duplicateApprove).toMatchObject({ idempotent: true });
    expect(duplicateApprove.proposal.status).toBe("approved");

    const applied = parseOk<{
      planRevision: number;
      proposal: { status: string; appliedRevision: number };
    }>(
      await runCli(
        "comments",
        "apply-proposal",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
        "--expected-revision",
        "1",
      ),
      "apply-proposal",
    );
    expect(applied.planRevision).toBe(2);
    expect(applied.proposal).toMatchObject({
      status: "applied",
      appliedRevision: 2,
    });
    const planAfter = JSON.parse(await readFile(planPath, "utf8")) as {
      revision: number;
      storeys: Array<{ objects: Array<{ name: string; label: string }> }>;
    };
    expect(planAfter.revision).toBe(2);
    expect(
      planAfter.storeys[0]?.objects.find((object) => object.name === "sofa")
        ?.label,
    ).toBe("Sofa v2");

    const resolved = parseOk<{ thread: { status: string } }>(
      await runCli(
        "comments",
        "resolve",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
      ),
      "resolve",
    );
    expect(resolved.thread.status).toBe("resolved");

    const proposeResolved = await runCli(
      "comments",
      "propose",
      "--plan",
      planPath,
      "--thread",
      "thread-1",
      "--input",
      opsPath,
      "--expected-revision",
      "2",
      "--message",
      "Should fail",
    );
    const resolvedError = parseError(proposeResolved, "propose resolved");
    expect(resolvedError.status).toBe(2);
    expect(resolvedError.error.type).toBe("invalid_input");

    const reopened = parseOk<{ thread: { status: string } }>(
      await runCli(
        "comments",
        "reopen",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
      ),
      "reopen",
    );
    expect(reopened.thread.status).toBe("open");
  }, 30000);

  it("emits structured error envelopes with the documented exit codes", async () => {
    const directory = await makeTempDirectory(
      "house-plan-cli-comments-errors-",
    );
    const { planPath } = await makePlan(groundOperations(), directory);
    const opsPath = await sofaOpsPath(directory, "Sofa v3");

    const unknownThread = await runCli(
      "comments",
      "context",
      "--plan",
      planPath,
      "--thread",
      "missing-thread",
    );
    expect(parseError(unknownThread, "unknown thread")).toMatchObject({
      status: 5,
      error: { type: "not_found" },
    });
    const unknownReply = await runCli(
      "comments",
      "reply",
      "--plan",
      planPath,
      "--thread",
      "missing-thread",
      "--message",
      "hello",
    );
    expect(parseError(unknownReply, "unknown reply").status).toBe(5);

    const exportPath = await exportAreaThread(
      directory,
      planPath,
      "nonexistent-level",
      "room-x",
    );
    expect(
      (
        await runCli(
          "comments",
          "import",
          "--plan",
          planPath,
          "--input",
          exportPath,
        )
      ).status,
    ).toBe(0);
    const stalePropose = await runCli(
      "comments",
      "propose",
      "--plan",
      planPath,
      "--thread",
      "thread-1",
      "--input",
      opsPath,
      "--expected-revision",
      "99",
      "--message",
      "stale",
    );
    expect(parseError(stalePropose, "stale propose")).toMatchObject({
      status: 5,
      error: { type: "revision_conflict" },
    });
    const invalidOps = join(directory, "invalid-ops.json");
    await writeFile(
      invalidOps,
      JSON.stringify([{ kind: "unknown.op" }]),
      "utf8",
    );
    const badPropose = await runCli(
      "comments",
      "propose",
      "--plan",
      planPath,
      "--thread",
      "thread-1",
      "--input",
      invalidOps,
      "--expected-revision",
      "1",
      "--message",
      "invalid",
    );
    expect(parseError(badPropose, "invalid ops")).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    expect(
      parseError(
        await runCli(
          "comments",
          "resolve",
          "--plan",
          planPath,
          "--thread",
          "missing-thread",
        ),
        "resolve missing",
      ).status,
    ).toBe(5);
  }, 20000);

  it("manages webhook registration via CLI with loopback/remote validation", async () => {
    const directory = await makeTempDirectory("house-plan-cli-webhook-");
    const { planPath } = await makePlan(groundOperations(), directory);
    const remoteRejected = await runCli(
      "comments",
      "webhook",
      "set",
      "--plan",
      planPath,
      "--url",
      "https://example.com/hook",
    );
    expect(parseError(remoteRejected, "remote webhook")).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    const set = parseOk<{ webhook: { url: string; allowRemote: boolean } }>(
      await runCli(
        "comments",
        "webhook",
        "set",
        "--plan",
        planPath,
        "--url",
        "http://127.0.0.1:9999/hook",
      ),
      "webhook set",
    );
    expect(set.webhook.url).toBe("http://127.0.0.1:9999/hook");
    const shown = parseOk<{ webhook: { url: string } | null }>(
      await runCli("comments", "webhook", "show", "--plan", planPath),
      "webhook show",
    );
    expect(shown.webhook?.url).toBe("http://127.0.0.1:9999/hook");
    const cleared = parseOk<{ webhook: null }>(
      await runCli("comments", "webhook", "clear", "--plan", planPath),
      "webhook clear",
    );
    expect(cleared.webhook).toBeNull();
    const afterClear = parseOk<{ webhook: string | null }>(
      await runCli("comments", "webhook", "show", "--plan", planPath),
      "webhook show cleared",
    );
    expect(afterClear.webhook).toBeNull();

    const remoteAllowed = parseOk<{
      webhook: { url: string; allowRemote: boolean };
    }>(
      await runCli(
        "comments",
        "webhook",
        "set",
        "--plan",
        planPath,
        "--url",
        "https://example.com/hook",
        "--allow-remote",
      ),
      "webhook allow-remote",
    );
    expect(remoteAllowed.webhook.allowRemote).toBe(true);
  });
});

describe("comments CLI watch and serve", () => {
  it("registers an opt-in watcher, streams events, and gates browser writes when it stops", async () => {
    const directory = await makeTempDirectory("house-plan-cli-presence-");
    const { planPath } = await makePlan(groundOperations(), directory);
    const serving = spawn(process.execPath, [
      bin,
      "comments",
      "serve",
      "--plan",
      planPath,
    ]);
    let watching: ReturnType<typeof spawn> | undefined;
    try {
      let serverOutput = "";
      serving.stdout.on("data", (chunk) => {
        serverOutput += String(chunk);
      });
      await waitForCondition(() => serverOutput.includes("\n"));
      const { url, port } = JSON.parse(serverOutput.trim()).data;
      const endpoint = new URL("/api/comments", url);
      const state = async () => (await (await fetch(endpoint)).json()).data;
      const post = (body: object) =>
        fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const draft = {
        action: "create",
        target: { kind: "plan" },
        text: "Synthetic draft",
      };
      expect((await state()).watcherConnected).toBe(false);
      expect((await post(draft)).status).toBe(503);

      const mismatched = await runCli(
        "comments",
        "watch",
        "--plan",
        planPath,
        "--comments",
        join(directory, "other.comments.json"),
        "--since",
        "0",
        "--register-port",
        String(port),
      );
      expect(parseError(mismatched, "wrong sidecar").status).toBe(2);
      expect((await state()).watcherConnected).toBe(false);

      watching = spawn(process.execPath, [
        bin,
        "comments",
        "watch",
        "--plan",
        planPath,
        "--since",
        "0",
        "--register-port",
        String(port),
      ]);
      let eventOutput = "";
      watching.stdout?.on("data", (chunk) => {
        eventOutput += String(chunk);
      });
      await waitForCondition(
        async () => (await state()).watcherConnected === true,
      );
      const created = await post(draft);
      expect(created.status).toBe(201);
      const { thread } = (await created.json()).data;
      await waitForCondition(() => eventOutput.includes("thread.created"));
      expect(JSON.parse(eventOutput.trim())).toMatchObject({
        type: "comments.watch",
        data: { cursor: 1, events: [{ seq: 1, threadId: thread.id }] },
      });
      watching.kill("SIGSTOP");
      await new Promise((resolveWait) => setTimeout(resolveWait, 2500));
      expect((await state()).watcherConnected).toBe(true);
      await waitForCondition(
        async () => (await state()).watcherConnected === false,
        6000,
      );
      watching.kill("SIGCONT");
      watching.kill();
      await waitForCondition(
        async () => (await state()).watcherConnected === false,
      );
      expect(
        (await post({ action: "reply", threadId: thread.id, text: "Keep me" }))
          .status,
      ).toBe(503);
      expect(
        (await post({ action: "resolve", threadId: thread.id })).status,
      ).toBe(200);
      expect(
        (await post({ action: "reopen", threadId: thread.id })).status,
      ).toBe(200);
      expect((await state()).threads[0].messages).toHaveLength(1);
    } finally {
      watching?.kill("SIGCONT");
      watching?.kill();
      serving.kill();
    }
  }, 18000);

  it("reports the watcher delivered cursor to the served viewer after emitting an event batch", async () => {
    const directory = await makeTempDirectory("house-plan-cli-delivery-");
    const { planPath } = await makePlan(groundOperations(), directory);
    const serving = spawn(
      process.execPath,
      [bin, "comments", "serve", "--plan", planPath, "--port", "0"],
      { cwd: root },
    );
    let watching: ReturnType<typeof spawn> | undefined;
    try {
      let serverOutput = "";
      serving.stdout.on("data", (chunk) => {
        serverOutput += String(chunk);
      });
      await waitForCondition(() => serverOutput.includes("\n"));
      const { url, port } = JSON.parse(serverOutput.trim()).data as {
        url: string;
        port: number;
      };
      const endpoint = new URL("/api/comments", url);
      const state = async () =>
        (await (await fetch(endpoint)).json()).data as {
          watcherConnected: boolean;
          watcherDeliveredSeq: number | null;
          eventSeq: number;
          planRevision: number;
        };
      watching = spawn(
        process.execPath,
        [
          bin,
          "comments",
          "watch",
          "--plan",
          planPath,
          "--since",
          "0",
          "--register-port",
          String(port),
        ],
        { cwd: root },
      );
      let eventOutput = "";
      watching.stdout?.on("data", (chunk) => {
        eventOutput += String(chunk);
      });
      await waitForCondition(
        async () => (await state()).watcherConnected === true,
      );
      expect((await state()).watcherDeliveredSeq).toBeNull();
      const created = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          target: { kind: "plan" },
          text: "Delivered event",
        }),
      });
      expect(created.status).toBe(201);
      await waitForCondition(() => eventOutput.includes("thread.created"));
      await waitForCondition(
        async () => (await state()).watcherDeliveredSeq === 1,
      );
      expect(await state()).toMatchObject({
        watcherConnected: true,
        watcherDeliveredSeq: 1,
        eventSeq: 1,
      });
      const sidecar = JSON.parse(
        await readFile(`${planPath}.comments.json`, "utf8"),
      ) as {
        eventSeq: number;
        events: Array<{ seq: number; type: string }>;
      };
      expect(sidecar.eventSeq).toBe(1);
      expect(sidecar.events.map((event) => event.type)).toEqual([
        "thread.created",
      ]);
    } finally {
      watching?.kill();
      serving.kill();
    }
  }, 15000);

  it("keeps comments watch event types and sidecar bytes unchanged across a version revert", async () => {
    const directory = await makeTempDirectory("house-plan-cli-watch-revert-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    expect(
      (
        await runCli(
          "comments",
          "import",
          "--plan",
          planPath,
          "--input",
          exportPath,
        )
      ).status,
    ).toBe(0);
    const sidecarPath = `${planPath}.comments.json`;
    const sidecarBytes = await readFile(sidecarPath);
    const saved = parseOk<{ id: string }>(
      await runCli("versions", "save", "--plan", planPath),
      "save version",
    );
    expect(saved.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
    const opsPath = join(directory, "relabel-sofa.json");
    await writeFile(
      opsPath,
      JSON.stringify([
        {
          kind: "object.upsert",
          level: "ground",
          entity: {
            name: "sofa",
            label: "Sectional sofa",
            center: { x: 300, y: 180 },
            width: 220,
            depth: 90,
            rotation: 0,
          },
        },
      ]),
      "utf8",
    );
    const applied = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      opsPath,
      "--expected-revision",
      "1",
    );
    expect(applied.status, applied.stderr).toBe(0);
    const reverted = parseOk<{ toRevision: number }>(
      await runCli(
        "versions",
        "revert",
        "--plan",
        planPath,
        "--version",
        saved.id,
        "--expected-revision",
        "2",
      ),
      "revert version",
    );
    expect(reverted.toRevision).toBe(3);
    expect((await readFile(sidecarPath)).equals(sidecarBytes)).toBe(true);
    expect(commentEventTypes).toEqual([
      "thread.created",
      "thread.replied",
      "thread.resolved",
      "thread.reopened",
      "proposal.created",
      "proposal.approved",
      "proposal.rejected",
      "proposal.applied",
    ]);
    const sidecar = JSON.parse(sidecarBytes.toString("utf8")) as {
      eventSeq: number;
      events: Array<{ type: string }>;
    };
    expect(sidecar.eventSeq).toBe(1);
    expect(sidecar.events.map((event) => event.type)).toEqual([
      "thread.created",
    ]);
    const watched = parseOk<{
      cursor: number;
      events: unknown[];
      timedOut: boolean;
    }>(
      await runCli(
        "comments",
        "watch",
        "--plan",
        planPath,
        "--since",
        "1",
        "--timeout-ms",
        "100",
        "--once",
      ),
      "watch after revert",
    );
    expect(watched).toMatchObject({
      cursor: 1,
      events: [],
      timedOut: true,
    });
  }, 15000);

  it("supports --once immediate events and waiting wakeup via watch", async () => {
    const directory = await makeTempDirectory("house-plan-cli-watch-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    expect(
      (
        await runCli(
          "comments",
          "import",
          "--plan",
          planPath,
          "--input",
          exportPath,
        )
      ).status,
    ).toBe(0);

    const immediate = parseOk<{
      cursor: number;
      events: Array<{ seq: number; type: string }>;
      truncated: boolean;
      timedOut: boolean;
    }>(
      await runCli(
        "comments",
        "watch",
        "--plan",
        planPath,
        "--since",
        "0",
        "--once",
      ),
      "watch immediate",
    );
    expect(immediate).toMatchObject({
      cursor: 1,
      truncated: false,
      timedOut: false,
    });
    expect(immediate.events.map((event) => event.type)).toEqual([
      "thread.created",
    ]);

    const timedOut = parseOk<{
      cursor: number;
      events: unknown[];
      timedOut: boolean;
    }>(
      await runCli(
        "comments",
        "watch",
        "--plan",
        planPath,
        "--since",
        "1",
        "--timeout-ms",
        "80",
        "--once",
      ),
      "watch once timeout",
    );
    expect(timedOut).toMatchObject({ cursor: 1, events: [], timedOut: true });

    const child = spawn(
      process.execPath,
      [
        bin,
        "comments",
        "watch",
        "--plan",
        planPath,
        "--since",
        "1",
        "--timeout-ms",
        "5000",
      ],
      { cwd: root },
    );
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    const exit = new Promise<number>((resolveExit) =>
      child.on("close", (code) => resolveExit(code ?? 1)),
    );
    await waitForCondition(
      () => child.pid !== undefined && child.exitCode === null,
    );
    const reply = await runCli(
      "comments",
      "reply",
      "--plan",
      planPath,
      "--thread",
      "thread-1",
      "--message",
      "wake the watcher",
    );
    expect(reply.status, reply.stderr).toBe(0);
    const code = await exit;
    expect(code, Buffer.concat(stderrChunks).toString("utf8")).toBe(0);
    const watchEnvelope = JSON.parse(
      Buffer.concat(stdoutChunks).toString("utf8"),
    ) as {
      ok: boolean;
      data: {
        cursor: number;
        events: Array<{ type: string }>;
        timedOut: boolean;
      };
    };
    expect(watchEnvelope.ok).toBe(true);
    expect(watchEnvelope.data.timedOut).toBe(false);
    expect(watchEnvelope.data.events.map((event) => event.type)).toContain(
      "thread.replied",
    );
    expect(watchEnvelope.data.cursor).toBe(2);
  }, 15000);

  it("serves the loopback viewer from `comments serve` and shuts down cleanly on SIGTERM", async () => {
    const directory = await makeTempDirectory("house-plan-cli-serve-");
    const { planPath, levelIds } = await makePlan(
      groundOperations(),
      directory,
    );
    const child = spawn(
      process.execPath,
      [bin, "comments", "serve", "--plan", planPath, "--port", "0"],
      { cwd: root },
    );
    const stderrChunks: Buffer[] = [];
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    const envelope = await new Promise<{
      ok: boolean;
      data: { url: string; host: string; port: number };
    }>((resolveEnvelope, rejectEnvelope) => {
      let buffer = "";
      const timer = setTimeout(
        () => rejectEnvelope(new Error("serve readiness timeout")),
        5000,
      );
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        const newline = buffer.indexOf("\n");
        if (newline >= 0) {
          clearTimeout(timer);
          resolveEnvelope(
            JSON.parse(buffer.slice(0, newline)) as {
              ok: boolean;
              data: { url: string; host: string; port: number };
            },
          );
        }
      });
      child.on("exit", (code) =>
        rejectEnvelope(
          new Error(
            `serve exited early with ${code}: ${Buffer.concat(stderrChunks).toString("utf8")}`,
          ),
        ),
      );
    });
    expect(envelope.ok).toBe(true);
    expect(envelope.data.host).toBe("127.0.0.1");
    expect(envelope.data.url).toBe(`http://127.0.0.1:${envelope.data.port}/`);

    const page = await fetch(envelope.data.url);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("<svg");
    expect(html).toContain('data-house-plan-viewer="1"');
    expect(html).toContain('id="view-2d"');
    expect(html).toContain('id="view-3d"');
    expect(html).toContain('id="viewer-3d"');
    expect(html).toContain('"scene3d"');
    expect(html).toContain("HousePlanViewer3d");
    expect(html).not.toContain("https://");
    expect(html.match(/<script\b/g)).toHaveLength(2);

    const watcher = new WatcherRegistration(
      commentsPathsFor(planPath),
      envelope.data.port,
    );
    await watcher.heartbeat(new AbortController().signal);
    const created = await fetch(`${envelope.data.url}api/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "create",
        target: {
          kind: "area",
          levelId: levelIds.ground ?? "",
          boundsCm: { x: 100, y: 100, width: 200, height: 150 },
        },
        text: "from CLI-served browser API",
        author: "owner",
      }),
    });
    expect(created.status).toBe(201);
    const sidecar = JSON.parse(
      await readFile(`${planPath}.comments.json`, "utf8"),
    ) as {
      threads: Array<{ messages: Array<{ text: string }> }>;
    };
    expect(sidecar.threads[0]?.messages[0]?.text).toBe(
      "from CLI-served browser API",
    );

    watcher.close();
    child.kill("SIGTERM");
    const exitCode = await new Promise<number>((resolveExit) =>
      child.on("close", (code) => resolveExit(code ?? 1)),
    );
    expect(exitCode, Buffer.concat(stderrChunks).toString("utf8")).toBe(0);
  }, 15000);

  it("serves every registered project from one loopback server with project routes, redirect and scoped watcher", async () => {
    const directory = await makeTempDirectory("house-plan-cli-serve-registry-");
    const domDir = join(directory, "dom");
    const cabinDir = join(directory, "cabin");
    await mkdir(domDir, { recursive: true });
    await mkdir(cabinDir, { recursive: true });
    const { planPath: domPlan } = await makePlan(groundOperations(), domDir);
    const { planPath: cabinPlan } = await makePlan(
      groundOperations(),
      cabinDir,
    );
    const registryPath = join(directory, "registry.json");
    await writeFile(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        activeProject: "cabin",
        projects: [
          {
            slug: "dom",
            name: "Dom",
            planPath: domPlan,
            agent: { label: "Claude" },
            watcher: {},
          },
          {
            slug: "cabin",
            name: "Cabin",
            planPath: cabinPlan,
            agent: { label: "Codex", instructions: "Keep rooms small" },
            watcher: {},
          },
        ],
      }),
      "utf8",
    );
    const serving = spawn(
      process.execPath,
      [bin, "comments", "serve", "--registry", registryPath, "--port", "0"],
      { cwd: root },
    );
    let watching: ReturnType<typeof spawn> | undefined;
    const stderrChunks: Buffer[] = [];
    serving.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    try {
      let serverOutput = "";
      serving.stdout.on("data", (chunk) => {
        serverOutput += String(chunk);
      });
      await waitForCondition(() => serverOutput.includes("\n"));
      const ready = JSON.parse(serverOutput.trim()) as {
        ok: boolean;
        data: {
          url: string;
          host: string;
          port: number;
          registry: string;
          activeProject: string | null;
          projects: Array<{
            slug: string;
            name: string;
            paths: { planPath: string; versionsDir: string };
          }>;
        };
      };
      expect(ready.ok).toBe(true);
      expect(ready.data.host).toBe("127.0.0.1");
      expect(ready.data.registry).toBe(registryPath);
      expect(ready.data.activeProject).toBe("cabin");
      expect(ready.data.projects.map((project) => project.slug)).toEqual([
        "dom",
        "cabin",
      ]);
      expect(ready.data.projects[0]?.paths.versionsDir).toBe(
        `${domPlan}.versions`,
      );

      const redirect = await fetch(ready.data.url, { redirect: "manual" });
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get("location")).toBe("/p/cabin/");

      const page = await fetch(`${ready.data.url}p/dom/`);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('data-house-plan-viewer="1"');
      expect(html).toContain('id="project-switcher"');
      expect(html).toContain('href="/p/cabin/"');
      expect(html).toContain("Claude");

      const domEndpoint = new URL("/api/projects/dom/comments", ready.data.url);
      const cabinEndpoint = new URL(
        "/api/projects/cabin/comments",
        ready.data.url,
      );
      const state = async (endpoint: URL) =>
        (await (await fetch(endpoint)).json()).data as {
          watcherConnected: boolean;
          watcherDeliveredSeq: number | null;
          threads: unknown[];
        };
      expect((await state(domEndpoint)).watcherConnected).toBe(false);
      expect((await state(cabinEndpoint)).watcherConnected).toBe(false);

      const unknown = await fetch(
        `${ready.data.url}api/projects/missing/comments`,
      );
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toMatchObject({
        ok: false,
        error: { type: "not_found" },
      });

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
          String(ready.data.port),
        ],
        { cwd: root },
      );
      await waitForCondition(
        async () => (await state(domEndpoint)).watcherConnected === true,
      );
      expect((await state(cabinEndpoint)).watcherConnected).toBe(false);
      watching.kill();
      watching = undefined;
    } finally {
      watching?.kill();
      serving.kill("SIGTERM");
    }
  }, 20000);

  it("refuses an empty project registry at startup with a structured error", async () => {
    const directory = await makeTempDirectory("house-plan-cli-empty-registry-");
    const registryPath = join(directory, "registry.json");
    await writeFile(
      registryPath,
      JSON.stringify({ schemaVersion: 1, projects: [] }),
      "utf8",
    );
    const refused = parseError(
      await runCli(
        "comments",
        "serve",
        "--registry",
        registryPath,
        "--port",
        "0",
      ),
      "empty registry serve",
    );
    expect(refused.status).toBe(2);
    expect(refused.error.type).toBe("invalid_input");
    expect(refused.error.message).toContain("no projects");

    const missing = parseError(
      await runCli(
        "comments",
        "serve",
        "--registry",
        join(directory, "missing-registry.json"),
        "--port",
        "0",
      ),
      "missing registry serve",
    );
    expect(missing.status).toBe(5);
    expect(missing.error.type).toBe("not_found");
  });

  it("supports custom --comments sidecar paths and asset directories", async () => {
    const directory = await makeTempDirectory(
      "house-plan-cli-custom-comments-",
    );
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    const customSidecar = join(directory, "review.comments.json");
    const imported = parseOk<{ eventSeq: number }>(
      await runCli(
        "comments",
        "import",
        "--plan",
        planPath,
        "--comments",
        customSidecar,
        "--input",
        exportPath,
      ),
      "import custom sidecar",
    );
    expect(imported.eventSeq).toBe(1);
    expect(existsSync(customSidecar)).toBe(true);
    const context = parseOk<{ pngPath: string }>(
      await runCli(
        "comments",
        "context",
        "--plan",
        planPath,
        "--comments",
        customSidecar,
        "--thread",
        "thread-1",
      ),
      "context custom sidecar",
    );
    expect(
      context.pngPath.startsWith(join(directory, "review.comments-assets")),
    ).toBe(true);
    expect(existsSync(context.pngPath)).toBe(true);
    const htmlPath = join(directory, "custom.html");
    const rendered = parseOk<{ sidecar: string; threads: number }>(
      await runCli(
        "render",
        "--plan",
        planPath,
        "--format",
        "html",
        "--out",
        htmlPath,
        "--comments",
        customSidecar,
      ),
      "render custom sidecar",
    );
    expect(rendered).toMatchObject({ sidecar: customSidecar, threads: 1 });
  });

  it("bounds and projects comments list with --limit and --fields", async () => {
    const directory = await makeTempDirectory("house-plan-cli-comments-list-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    const exported = JSON.parse(await readFile(exportPath, "utf8")) as {
      schemaVersion: number;
      threads: Array<{
        id: string;
        messages: Array<{ id: string }>;
      }>;
    };
    const firstThread = exported.threads[0];
    if (firstThread) {
      exported.threads.push({
        ...firstThread,
        id: "thread-2",
        messages: firstThread.messages.map((message) => ({
          ...message,
          id: "msg-2",
        })),
      });
    }
    await writeFile(exportPath, JSON.stringify(exported), "utf8");
    expect(
      (
        await runCli(
          "comments",
          "import",
          "--plan",
          planPath,
          "--input",
          exportPath,
        )
      ).status,
    ).toBe(0);

    const bounded = parseOk<{
      threads: Array<{ id: string; status: string }>;
    }>(
      await runCli(
        "comments",
        "list",
        "--plan",
        planPath,
        "--limit",
        "1",
        "--fields",
        "id,status",
      ),
      "list limit",
    );
    expect(bounded.threads).toEqual([{ id: "thread-1", status: "open" }]);
    parseOk(
      await runCli(
        "comments",
        "resolve",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
      ),
      "resolve first thread",
    );
    const filtered = parseOk<{ eventSeq: number; threads: unknown[] }>(
      await runCli(
        "comments",
        "list",
        "--plan",
        planPath,
        "--status",
        "open",
        "--limit",
        "1",
        "--fields",
        "id,status",
      ),
      "filter before applying limit",
    );
    expect(filtered).toMatchObject({
      eventSeq: 3,
      threads: [{ id: "thread-2", status: "open" }],
    });
    const invalid = parseError(
      await runCli(
        "comments",
        "list",
        "--plan",
        planPath,
        "--fields",
        "id,bogus",
      ),
      "list invalid field",
    );
    expect(invalid.status).toBe(2);
    expect(invalid.error.type).toBe("invalid_input");
  });

  it("lists render --format html and all comments subcommands in command discovery", async () => {
    const envelope = JSON.parse((await runCli("commands")).stdout) as {
      data: { commands: string[]; exitCodes: Record<string, string> };
    };
    const commands = envelope.data.commands;
    expect(commands).toContain(
      "render --plan FILE --format html --out FILE [--level LEVEL] [--style technical|presentation] [--area-mode axis|net] [--comments FILE] [--allow-invalid] [--overwrite]",
    );
    for (const expected of [
      "comments list --plan FILE [--comments FILE] [--status open|waiting_approval|resolved] [--limit N] [--fields LIST] [--include-strokes]",
      "comments context --plan FILE --thread ID [--no-render] [--comments FILE] [--include-strokes] [--full]",
      "comments reply --plan FILE --thread ID --message TEXT [--attach FILE.png] [--author agent|owner] [--comments FILE] [--include-strokes] [--full]",
      "comments propose --plan FILE --thread ID --input FILE --expected-revision N --message TEXT [--comments FILE] [--include-strokes] [--full]",
      "comments approve --plan FILE --thread ID [--proposal ID] [--comments FILE] [--include-strokes] [--full]",
      "comments reject --plan FILE --thread ID [--proposal ID] [--comments FILE] [--include-strokes] [--full]",
      "comments apply-proposal --plan FILE --thread ID [--proposal ID] --expected-revision N [--comments FILE] [--include-strokes] [--full]",
      "comments resolve --plan FILE --thread ID [--author agent|owner] [--comments FILE] [--include-strokes] [--full]",
      "comments reopen --plan FILE --thread ID [--author agent|owner] [--comments FILE] [--include-strokes] [--full]",
      "comments import --plan FILE --input FILE [--comments FILE] [--include-strokes]",
      "comments watch --plan FILE --since N [--timeout-ms N] [--once] [--types LIST] [--comments FILE]",
      "comments watch --plan FILE --since N --register-port PORT [--types LIST] [--comments FILE]",
      "comments wait-log --log FILE --cursor-file FILE [--author LABEL]",
      "comments serve --plan FILE [--port N] [--comments FILE]",
      "comments serve --registry FILE [--port N]",
      "comments webhook set --plan FILE --url URL [--allow-remote] [--comments FILE]",
      "comments webhook show --plan FILE [--comments FILE]",
      "comments webhook clear --plan FILE [--comments FILE]",
    ])
      expect(commands).toContain(expected);
    expect(envelope.data.exitCodes["5"]).toContain("revision conflict");
  });
});

describe("comments wait-log CLI", () => {
  const watchLine = (
    cursor: number,
    actors: readonly (string | undefined)[],
    truncated = false,
  ) =>
    JSON.stringify({
      ok: true,
      type: "comments.watch",
      schemaVersion: 1,
      data: {
        cursor,
        truncated,
        timedOut: false,
        events: actors.map((actor, index) => ({
          seq: cursor - actors.length + index + 1,
          type: "thread.created",
          threadId: "thread-1",
          createdAt: "2026-01-01T00:00:00.000Z",
          planRevision: 1,
          actor,
        })),
      },
    });

  it("skips agent-only events and returns complete owner batches for acknowledgement", async () => {
    const directory = await makeTempDirectory("house-plan-cli-wait-log-");
    const log = join(directory, "watch.jsonl");
    const cursorFile = join(directory, "cursor");
    await writeFile(log, `${watchLine(1, ["agent"])}\n`);
    await writeFile(cursorFile, "0\n");
    const args = [
      "comments",
      "wait-log",
      "--log",
      log,
      "--cursor-file",
      cursorFile,
      "--author",
      "agent",
    ];
    const waiting = runCli(...args);
    try {
      await waitForCondition(
        async () => (await readFile(cursorFile, "utf8")).trim() === "1",
      );
      const next = watchLine(3, ["agent", "owner"]);
      await appendFile(log, next.slice(0, -1));
      await appendFile(log, `${next.slice(-1)}\n`);
      const result = parseOk(await waiting, "wake on owner");
      expect(result).toMatchObject({
        lastCursor: 1,
        maxCursor: 3,
        batches: [{ data: { events: [{ seq: 3, actor: "owner" }] } }],
      });
      expect(await readFile(cursorFile, "utf8")).toBe("1\n");
      expect(
        parseOk(await runCli(...args), "replay unacknowledged event"),
      ).toEqual(result);
      await writeFile(cursorFile, "3\n");
      await appendFile(log, `${watchLine(4, [], true)}\n`);
      expect(
        parseOk(await runCli(...args), "wake on truncated history"),
      ).toMatchObject({
        lastCursor: 3,
        maxCursor: 4,
        batches: [{ data: { truncated: true, events: [] } }],
      });
    } finally {
      await waiting;
    }
  });

  it("rejects invalid cursors without rewriting them", async () => {
    const directory = await makeTempDirectory("house-plan-cli-wait-log-");
    const log = join(directory, "watch.jsonl");
    const cursorFile = join(directory, "cursor");
    await writeFile(log, "");
    await writeFile(cursorFile, "-1\n");
    const invalid = parseError(
      await runCli(
        "comments",
        "wait-log",
        "--log",
        log,
        "--cursor-file",
        cursorFile,
      ),
      "invalid cursor",
    );
    expect(invalid).toMatchObject({
      status: 2,
      error: {
        type: "invalid_input",
        message: expect.stringContaining("non-negative integer"),
      },
    });
    expect(await readFile(cursorFile, "utf8")).toBe("-1\n");
  });
});

describe("comments area drawing CLI", () => {
  const drawing = {
    strokes: [
      {
        points: [
          { x: 150, y: 140 },
          { x: 220, y: 180 },
          { x: 280, y: 210 },
        ],
      },
    ],
  };

  const areaExportWithDrawing = async (
    directory: string,
    planPath: string,
    levelId: string,
    roomId: string,
  ): Promise<string> => {
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelId,
      roomId,
    );
    const exported = JSON.parse(await readFile(exportPath, "utf8")) as {
      threads: Array<{ messages: Array<Record<string, unknown>> }>;
    };
    const message = exported.threads[0]?.messages[0];
    if (message) message.drawing = drawing;
    await writeFile(exportPath, JSON.stringify(exported), "utf8");
    return exportPath;
  };

  it("rasterizes imported area drawings deterministically and exposes attachment paths in list and context", async () => {
    const directory = await makeTempDirectory("house-plan-cli-area-draw-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await areaExportWithDrawing(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    const firstImport = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(firstImport.status, firstImport.stderr).toBe(0);
    const paths = commentsPathsFor(planPath);
    const sidecarPath = paths.sidecarPath;
    const firstSidecar = JSON.parse(await readFile(sidecarPath, "utf8")) as {
      threads: Array<{
        id: string;
        messages: Array<{
          id: string;
          attachment?: string;
          drawing?: unknown;
        }>;
      }>;
    };
    const message = firstSidecar.threads[0]?.messages[0];
    expect(message?.drawing).toEqual(drawing);
    expect(message?.attachment).toMatch(
      /^note-thread-1-msg-1-[a-f0-9]{16}\.png$/u,
    );
    const attachment = message?.attachment ?? "";
    const attachmentPath = join(paths.assetsDir, attachment);
    expect(existsSync(attachmentPath)).toBe(true);
    const bytes = await readFile(attachmentPath);
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBe(1200);

    const secondImport = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(secondImport.status, secondImport.stderr).toBe(0);
    const reimportedSidecar = JSON.parse(
      await readFile(sidecarPath, "utf8"),
    ) as { threads: Array<{ messages: Array<{ attachment?: string }> }> };
    expect(reimportedSidecar.threads[0]?.messages[0]?.attachment).toBe(
      attachment,
    );
    expect((await readFile(attachmentPath)).equals(bytes)).toBe(true);

    const listed = parseOk<{
      threads: Array<{
        messages: Array<{
          attachment?: string;
          attachmentPath?: string;
          drawing?: unknown;
        }>;
      }>;
    }>(await runCli("comments", "list", "--plan", planPath), "list");
    expect(listed.threads[0]?.messages[0]).toMatchObject({
      attachment,
      attachmentPath,
      drawing: { strokeCount: 1, pointCount: 3 },
    });
    const listedWithStrokes = parseOk<{
      threads: Array<{
        messages: Array<{
          attachment?: string;
          attachmentPath?: string;
          drawing?: unknown;
        }>;
      }>;
    }>(
      await runCli("comments", "list", "--plan", planPath, "--include-strokes"),
      "list include strokes",
    );
    expect(listedWithStrokes.threads[0]?.messages[0]).toMatchObject({
      attachment,
      attachmentPath,
      drawing,
    });
    const projected = parseOk<{
      threads: Array<{ messages: Array<{ attachmentPath?: string }> }>;
    }>(
      await runCli(
        "comments",
        "list",
        "--plan",
        planPath,
        "--fields",
        "id,messages",
      ),
      "list projected",
    );
    expect(projected.threads[0]?.messages[0]?.attachmentPath).toBe(
      attachmentPath,
    );

    const context = parseOk<{
      pngPath: string;
      pngFile: string;
      annotatedPngPath?: string;
      annotatedPngFile?: string;
      messages: Array<{ drawing?: unknown }>;
      thread: Record<string, unknown>;
    }>(
      await runCli(
        "comments",
        "context",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
      ),
      "context",
    );
    expect(context.pngFile).toMatch(/^context-thread-1-[a-f0-9]{8}\.png$/);
    expect(context.annotatedPngFile).toBe(attachment);
    expect(context.annotatedPngPath).toBe(attachmentPath);
    expect(existsSync(context.annotatedPngPath ?? "")).toBe(true);
    expect(existsSync(context.pngPath)).toBe(true);
    expect(context.messages[0]?.drawing).toEqual({
      strokeCount: 1,
      pointCount: 3,
    });
    expect("messages" in context.thread).toBe(false);

    const fullContext = parseOk<{
      messages: Array<{ drawing?: unknown }>;
      thread: { messages: Array<{ drawing?: unknown }> };
    }>(
      await runCli(
        "comments",
        "context",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
        "--full",
        "--include-strokes",
      ),
      "context full include strokes",
    );
    expect(fullContext.messages[0]?.drawing).toEqual(drawing);
    expect(fullContext.thread.messages[0]?.drawing).toEqual(drawing);

    const compactReply = parseOk<{
      thread: Record<string, unknown>;
      message: { text: string };
    }>(
      await runCli(
        "comments",
        "reply",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
        "--message",
        "Compact reply",
      ),
      "compact reply",
    );
    expect("messages" in compactReply.thread).toBe(false);
    expect(compactReply.message.text).toBe("Compact reply");

    const fullReply = parseOk<{
      thread: { messages: Array<{ text: string; drawing?: unknown }> };
    }>(
      await runCli(
        "comments",
        "reply",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
        "--message",
        "Full reply",
        "--full",
      ),
      "full reply",
    );
    expect(fullReply.thread.messages.at(-1)?.text).toBe("Full reply");
    expect(fullReply.thread.messages[0]?.drawing).toEqual({
      strokeCount: 1,
      pointCount: 3,
    });
  }, 20000);

  it("does not rewrite saved area PNGs on empty or idempotent re-import after the plan changes", async () => {
    const directory = await makeTempDirectory("house-plan-cli-area-reimport-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await areaExportWithDrawing(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    const firstImport = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(firstImport.status, firstImport.stderr).toBe(0);
    const paths = commentsPathsFor(planPath);
    const sidecar = JSON.parse(await readFile(paths.sidecarPath, "utf8")) as {
      threads: Array<{ messages: Array<{ attachment?: string }> }>;
    };
    const attachment = sidecar.threads[0]?.messages[0]?.attachment ?? "";
    const attachmentPath = join(paths.assetsDir, attachment);
    const savedBytes = await readFile(attachmentPath);

    const plan = JSON.parse(await readFile(planPath, "utf8")) as {
      revision: number;
    };
    const opsPath = join(directory, "move-sofa.json");
    await writeFile(
      opsPath,
      JSON.stringify([
        {
          kind: "object.upsert",
          level: "ground",
          entity: {
            name: "sofa",
            label: "Sofa",
            center: { x: 200, y: 200 },
            width: 220,
            depth: 90,
            rotation: 0,
          },
        },
      ]),
      "utf8",
    );
    const moved = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      opsPath,
      "--expected-revision",
      String(plan.revision),
    );
    expect(moved.status, moved.stderr).toBe(0);

    const emptyExportPath = join(directory, "empty-export.json");
    await writeFile(
      emptyExportPath,
      JSON.stringify({ schemaVersion: 1, threads: [] }),
      "utf8",
    );
    const emptyImport = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      emptyExportPath,
    );
    expect(emptyImport.status, emptyImport.stderr).toBe(0);
    expect((await readFile(attachmentPath)).equals(savedBytes)).toBe(true);

    const idempotentImport = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(idempotentImport.status, idempotentImport.stderr).toBe(0);
    expect((await readFile(attachmentPath)).equals(savedBytes)).toBe(true);
  }, 20000);

  it("gives each imported area message its own saved PNG without rewriting an earlier message image after the plan changes", async () => {
    const directory = await makeTempDirectory("house-plan-cli-area-message-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await areaExportWithDrawing(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    const firstImport = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(firstImport.status, firstImport.stderr).toBe(0);
    const paths = commentsPathsFor(planPath);
    const firstSidecar = JSON.parse(
      await readFile(paths.sidecarPath, "utf8"),
    ) as {
      threads: Array<{ messages: Array<{ id: string; attachment?: string }> }>;
    };
    const firstMessage = firstSidecar.threads[0]?.messages[0];
    const firstAttachment = firstMessage?.attachment ?? "";
    const firstAssetPath = join(paths.assetsDir, firstAttachment);
    const firstBytes = await readFile(firstAssetPath);

    const plan = JSON.parse(await readFile(planPath, "utf8")) as {
      revision: number;
    };
    const opsPath = join(directory, "move-sofa.json");
    await writeFile(
      opsPath,
      JSON.stringify([
        {
          kind: "object.upsert",
          level: "ground",
          entity: {
            name: "sofa",
            label: "Sofa",
            center: { x: 200, y: 200 },
            width: 220,
            depth: 90,
            rotation: 0,
          },
        },
      ]),
      "utf8",
    );
    const moved = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      opsPath,
      "--expected-revision",
      String(plan.revision),
    );
    expect(moved.status, moved.stderr).toBe(0);

    const exported = JSON.parse(await readFile(exportPath, "utf8")) as {
      threads: Array<{
        updatedAt: string;
        messages: Array<Record<string, unknown>>;
      }>;
    };
    const exportedThread = exported.threads[0];
    exportedThread?.messages.push({
      id: "msg-2",
      author: "agent",
      createdAt: "2026-01-02T00:00:00.000Z",
      text: "Same drawing on the changed plan",
      drawing,
    });
    if (exportedThread) exportedThread.updatedAt = "2026-01-02T00:00:00.000Z";
    const secondExportPath = join(directory, "second-message.json");
    await writeFile(secondExportPath, JSON.stringify(exported), "utf8");
    const secondImport = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      secondExportPath,
    );
    expect(secondImport.status, secondImport.stderr).toBe(0);

    const secondSidecar = JSON.parse(
      await readFile(paths.sidecarPath, "utf8"),
    ) as {
      threads: Array<{ messages: Array<{ id: string; attachment?: string }> }>;
    };
    const messages = secondSidecar.threads[0]?.messages ?? [];
    expect(messages.map((message) => message.id)).toEqual(["msg-1", "msg-2"]);
    const secondAttachment = messages[1]?.attachment ?? "";
    expect(messages[0]?.attachment).toBe(firstAttachment);
    expect(secondAttachment).not.toBe("");
    expect(secondAttachment).not.toBe(firstAttachment);
    expect((await readFile(firstAssetPath)).equals(firstBytes)).toBe(true);
    const secondBytes = await readFile(join(paths.assetsDir, secondAttachment));
    expect(secondBytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(secondBytes.equals(firstBytes)).toBe(false);
  }, 20000);

  it("ignores client-supplied imported attachments and leaves existing saved assets untouched", async () => {
    const directory = await makeTempDirectory("house-plan-cli-area-attached-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await areaExportWithDrawing(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    const firstImport = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(firstImport.status, firstImport.stderr).toBe(0);
    const paths = commentsPathsFor(planPath);
    const victimSidecar = JSON.parse(
      await readFile(paths.sidecarPath, "utf8"),
    ) as { threads: Array<{ messages: Array<{ attachment?: string }> }> };
    const victimAttachment =
      victimSidecar.threads[0]?.messages[0]?.attachment ?? "";
    expect(victimAttachment).toMatch(/^note-/u);
    const victimPath = join(paths.assetsDir, victimAttachment);
    const victimBytes = await readFile(victimPath);
    const assetsBefore = await readdir(paths.assetsDir);

    const plan = JSON.parse(await readFile(planPath, "utf8")) as {
      revision: number;
    };
    const timestamp = "2026-01-01T00:00:00.000Z";
    const spoofPath = join(directory, "spoof.json");
    await writeFile(
      spoofPath,
      JSON.stringify({
        schemaVersion: 1,
        threads: [
          {
            id: "spoof-thread",
            status: "open",
            target: {
              kind: "area",
              levelId: levelIds.ground ?? "",
              boundsCm: { x: 100, y: 100, width: 300, height: 200 },
              elements: [
                { kind: "room", id: roomId, lastSeenName: "Old living" },
              ],
            },
            messages: [
              {
                id: "spoof-message",
                author: "owner",
                createdAt: timestamp,
                text: "Reference another thread's image",
                attachment: victimAttachment,
              },
            ],
            proposals: [],
            planRevision: plan.revision,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
      }),
      "utf8",
    );
    const imported = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      spoofPath,
    );
    expect(imported.status, imported.stderr).toBe(0);
    const sidecar = JSON.parse(await readFile(paths.sidecarPath, "utf8")) as {
      threads: Array<{
        id: string;
        messages: Array<{ id: string; attachment?: string }>;
      }>;
    };
    const spoofThread = sidecar.threads.find(
      (thread) => thread.id === "spoof-thread",
    );
    expect(spoofThread?.messages[0]?.attachment).toBeUndefined();
    expect(await readdir(paths.assetsDir)).toEqual(assetsBefore);
    expect((await readFile(victimPath)).equals(victimBytes)).toBe(true);
  }, 20000);

  it("rejects imports that exceed the per-import area note raster limit without writing the sidecar", async () => {
    const directory = await makeTempDirectory("house-plan-cli-area-cap-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const plan = JSON.parse(await readFile(planPath, "utf8")) as {
      revision: number;
    };
    const timestamp = "2026-01-01T00:00:00.000Z";
    const threads = Array.from({ length: 101 }, (_, index) => ({
      id: `cap-thread-${index}`,
      status: "open",
      target: {
        kind: "area",
        levelId: levelIds.ground ?? "",
        boundsCm: { x: 100, y: 100, width: 300, height: 200 },
        elements: [{ kind: "room", id: roomId, lastSeenName: "Old living" }],
      },
      messages: [
        {
          id: `cap-message-${index}`,
          author: "owner",
          createdAt: timestamp,
          text: "Drawn note",
          drawing: { strokes: [{ points: [{ x: 150, y: 150 }] }] },
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: timestamp,
      updatedAt: timestamp,
    }));
    const exportPath = join(directory, "many-areas.json");
    await writeFile(
      exportPath,
      JSON.stringify({ schemaVersion: 1, threads }),
      "utf8",
    );
    const refused = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(refused.status).toBe(2);
    expect(parseError(refused, "over import cap").error.type).toBe(
      "invalid_input",
    );
    const paths = commentsPathsFor(planPath);
    expect(existsSync(paths.sidecarPath)).toBe(false);
    expect(existsSync(paths.assetsDir)).toBe(false);
  }, 20000);

  it("rejects imported drawings outside area bounds or over the stroke and point caps", async () => {
    const directory = await makeTempDirectory("house-plan-cli-area-bad-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    const exported = JSON.parse(await readFile(exportPath, "utf8")) as {
      threads: Array<{ messages: Array<Record<string, unknown>> }>;
    };
    const message = exported.threads[0]?.messages[0];
    if (message) {
      message.drawing = {
        strokes: [{ points: [{ x: 700, y: 140 }] }],
      };
    }
    await writeFile(exportPath, JSON.stringify(exported), "utf8");
    const outOfBounds = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(outOfBounds.status).toBe(2);
    expect(parseError(outOfBounds, "out of bounds").error.type).toBe(
      "invalid_input",
    );
    if (message) {
      message.drawing = {
        strokes: Array.from({ length: 101 }, () => ({
          points: [{ x: 150, y: 150 }],
        })),
      };
    }
    await writeFile(exportPath, JSON.stringify(exported), "utf8");
    const tooManyStrokes = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(tooManyStrokes.status).toBe(2);
    expect(parseError(tooManyStrokes, "too many strokes").error.type).toBe(
      "invalid_input",
    );
    if (message) {
      message.drawing = {
        strokes: [
          {
            points: Array.from({ length: 2001 }, () => ({ x: 150, y: 150 })),
          },
        ],
      };
    }
    await writeFile(exportPath, JSON.stringify(exported), "utf8");
    const tooManyPoints = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(tooManyPoints.status).toBe(2);
    expect(parseError(tooManyPoints, "too many points").error.type).toBe(
      "invalid_input",
    );
  }, 20000);

  it("keeps legacy imported area notes without drawing or attachment unchanged", async () => {
    const directory = await makeTempDirectory("house-plan-cli-area-legacy-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    const imported = await runCli(
      "comments",
      "import",
      "--plan",
      planPath,
      "--input",
      exportPath,
    );
    expect(imported.status, imported.stderr).toBe(0);
    const sidecar = JSON.parse(
      await readFile(`${planPath}.comments.json`, "utf8"),
    ) as { threads: Array<{ messages: Array<Record<string, unknown>> }> };
    const message = sidecar.threads[0]?.messages[0] ?? {};
    expect(message.attachment).toBeUndefined();
    expect(message.drawing).toBeUndefined();
    const context = parseOk<{ annotatedPngPath?: string }>(
      await runCli(
        "comments",
        "context",
        "--plan",
        planPath,
        "--thread",
        "thread-1",
      ),
      "legacy context",
    );
    expect(context.annotatedPngPath).toBeUndefined();
  }, 20000);

  it.each([
    { x: 0, y: 0, width: 600, height: 0.1 },
    { x: 0, y: 0, width: 2000, height: 0.1 },
    { x: 0, y: 0, width: 100000, height: 0.1 },
    { x: 100, y: 0, width: 0.1, height: 2000 },
  ])(
    "rasterizes imported thin $width x $height cm area notes into saved PNGs",
    async ({ x, y, width, height }) => {
      const directory = await makeTempDirectory("house-plan-cli-area-thin-");
      const { planPath, levelIds } = await makePlan(
        groundOperations(),
        directory,
      );
      const plan = JSON.parse(await readFile(planPath, "utf8")) as {
        revision: number;
      };
      const timestamp = "2026-01-01T00:00:00.000Z";
      const exportPath = join(directory, "thin-area.json");
      await writeFile(
        exportPath,
        JSON.stringify({
          schemaVersion: 1,
          threads: [
            {
              id: `thin-area-${width}x${height}`,
              status: "open",
              target: {
                kind: "area",
                levelId: levelIds.ground ?? "",
                boundsCm: { x, y, width, height },
                elements: [],
              },
              messages: [
                {
                  id: "thin-message",
                  author: "owner",
                  createdAt: timestamp,
                  text: "Thin area",
                  drawing: { strokes: [] },
                },
              ],
              proposals: [],
              planRevision: plan.revision,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          ],
        }),
        "utf8",
      );
      const imported = await runCli(
        "comments",
        "import",
        "--plan",
        planPath,
        "--input",
        exportPath,
      );
      expect(imported.status, imported.stderr).toBe(0);
      const paths = commentsPathsFor(planPath);
      const sidecar = JSON.parse(await readFile(paths.sidecarPath, "utf8")) as {
        threads: Array<{ messages: Array<{ attachment?: string }> }>;
      };
      const attachment = sidecar.threads[0]?.messages[0]?.attachment ?? "";
      expect(attachment).toMatch(/^note-.*-[a-f0-9]{16}\.png$/u);
      const bytes = await readFile(join(paths.assetsDir, attachment));
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(bytes.readUInt32BE(16)).toBeGreaterThan(0);
      expect(bytes.readUInt32BE(20)).toBeGreaterThanOrEqual(1);
      expect(bytes.readUInt32BE(20)).toBeLessThanOrEqual(16384);
    },
    20000,
  );
});

describe("live comment review", () => {
  it("reads a thread without rendering and posts a PNG reply", async () => {
    const directory = await makeTempDirectory("house-plan-comment-reply-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    parseOk(
      await runCli(
        "comments",
        "import",
        "--plan",
        planPath,
        "--input",
        exportPath,
      ),
      "import",
    );
    const paths = commentsPathsFor(planPath);
    const threadArgs = ["--plan", planPath, "--thread", "thread-1"];
    const context = parseOk<{ messages: unknown[] }>(
      await runCli("comments", "context", ...threadArgs, "--no-render"),
      "read-only context",
    );
    expect(context.messages).toHaveLength(1);
    expect(context).not.toHaveProperty("pngPath");
    expect(existsSync(paths.assetsDir)).toBe(false);

    const png = parseOk<{ pngPath: string }>(
      await runCli("comments", "context", ...threadArgs),
      "render context",
    );
    const rejected = await runCli(
      "comments",
      "reply",
      ...threadArgs,
      "--message",
      "Invalid preview",
      "--attach",
      exportPath,
    );
    expect(parseError(rejected, "invalid attachment").status).toBe(2);

    const reply = parseOk<{ message: { attachment: string; author: string } }>(
      await runCli(
        "comments",
        "reply",
        ...threadArgs,
        "--message",
        "Preview",
        "--attach",
        png.pngPath,
      ),
      "reply with attachment",
    );
    expect(reply.message.author).toBe("agent");
    expect(
      await readFile(join(paths.assetsDir, reply.message.attachment)),
    ).toEqual(await readFile(png.pngPath));
    const updated = parseOk<{ messages: Array<{ attachment?: string }> }>(
      await runCli("comments", "context", ...threadArgs, "--no-render"),
      "read reply",
    );
    expect(updated.messages).toHaveLength(2);
    expect(updated.messages[1]?.attachment).toBe(reply.message.attachment);
  });

  it("attributes status changes to the given author", async () => {
    const directory = await makeTempDirectory("house-plan-comment-status-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    parseOk(
      await runCli(
        "comments",
        "import",
        "--plan",
        planPath,
        "--input",
        exportPath,
      ),
      "import",
    );
    const threadArgs = [
      "--plan",
      planPath,
      "--thread",
      "thread-1",
      "--author",
      "agent",
    ];
    parseOk(await runCli("comments", "resolve", ...threadArgs), "resolve");
    parseOk(await runCli("comments", "reopen", ...threadArgs), "reopen");
    const { events } = parseOk<{ events: unknown[] }>(
      await runCli(
        "comments",
        "watch",
        "--plan",
        planPath,
        "--since",
        "1",
        "--once",
      ),
      "status events",
    );
    expect(events).toMatchObject([
      { type: "thread.resolved", actor: "agent" },
      { type: "thread.reopened", actor: "agent" },
    ]);
  });

  it("retries disconnected heartbeats and delivery reports without replaying batches", async () => {
    const directory = await makeTempDirectory("house-plan-watch-reconnect-");
    const { planPath, levelIds, roomId } = await makePlan(
      groundOperations(),
      directory,
    );
    const exportPath = await exportAreaThread(
      directory,
      planPath,
      levelIds.ground ?? "",
      roomId,
    );
    parseOk(
      await runCli(
        "comments",
        "import",
        "--plan",
        planPath,
        "--input",
        exportPath,
      ),
      "import",
    );
    let heartbeats = 0;
    const reports: string[] = [];
    const server = createServer((request, response) => {
      const cursor = request.headers["x-house-plan-watch-delivered"];
      if (typeof cursor === "string") {
        reports.push(cursor);
        if (reports.length === 1) {
          request.socket.destroy();
          return;
        }
      } else {
        heartbeats += 1;
        if (heartbeats === 1) {
          request.socket.destroy();
          return;
        }
      }
      response.writeHead(204).end();
    });
    try {
      await new Promise<void>((ready, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", ready);
      });
      const address = server.address();
      if (address === null || typeof address === "string")
        throw new Error("Missing test server port");
      const watching = spawn(process.execPath, [
        bin,
        "comments",
        "watch",
        "--plan",
        planPath,
        "--since",
        "0",
        "--register-port",
        String(address.port),
      ]);
      let output = "";
      let stderr = "";
      watching.stdout.on("data", (chunk) => {
        output += String(chunk);
      });
      watching.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      try {
        await waitForCondition(
          () => reports.length >= 2 || watching.exitCode !== null,
        );
        expect(watching.exitCode, stderr).toBeNull();
        expect(reports).toEqual(["1", "1"]);
        parseOk(
          await runCli(
            "comments",
            "reply",
            "--plan",
            planPath,
            "--thread",
            "thread-1",
            "--message",
            "Next",
          ),
          "new reply",
        );
        await waitForCondition(() => reports.includes("2"));
        expect(
          output
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line).data.cursor),
        ).toEqual([1, 2]);
        expect(stderr).toBe("");
      } finally {
        watching.kill();
        await new Promise<void>((resolveExit) => {
          if (watching.exitCode !== null || watching.signalCode !== null)
            resolveExit();
          else watching.once("exit", () => resolveExit());
        });
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((close) => server.close(() => close()));
    }
  }, 12000);
});
