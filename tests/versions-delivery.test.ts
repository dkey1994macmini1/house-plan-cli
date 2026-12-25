import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Either from "effect/Either";
import { afterEach, describe, expect, it } from "vitest";
import {
  changeThreadStatus,
  commentsPathsFor,
  createThread,
  decideProposal,
  emptySidecar,
  proposeChanges,
  type ServedProject,
  startCommentsServer,
} from "../src/modules/comments/index.js";
import { savePlan } from "../src/modules/filesystem/plan-file.js";
import {
  apply,
  type HousePlan,
  type Operation,
} from "../src/modules/plan/index.js";
import { planPathSet } from "../src/modules/projects/index.js";
import { fixedClock, groundPlan, twoStoreyPlan } from "./comments-fixture.js";
import { versionsServicePort } from "./versions-port.js";

type HttpResult = Readonly<{
  status: number;
  headers: Record<string, unknown>;
  body: string;
}>;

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

const send = (
  port: number,
  path: string,
  options: Readonly<{
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }> = {},
): Promise<HttpResult> =>
  new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });

const postJson = (
  port: number,
  path: string,
  payload: unknown,
): Promise<HttpResult> =>
  send(port, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

const unwrapEither = <T>(result: Either.Either<T, { message: string }>): T => {
  if (Either.isLeft(result)) throw new Error(result.left.message);
  return result.right;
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

const writePlanContent = async (
  planPath: string,
  plan: HousePlan,
): Promise<void> => {
  await writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
};

const pendingProposalSidecar = async (
  plan: HousePlan,
  sidecarPath: string,
): Promise<void> => {
  const created = unwrapEither(
    createThread(
      plan,
      emptySidecar(plan.revision),
      { target: { kind: "plan" }, text: "Review the sofa" },
      fixedClock(),
    ),
  );
  const proposed = unwrapEither(
    proposeChanges(
      plan,
      created.sidecar,
      {
        threadId: created.thread.id,
        rawOperations: sofaRelabelOperations("Proposed sofa"),
        expectedRevision: plan.revision,
        message: "Change the sofa",
      },
      fixedClock(),
    ),
  );
  await writeFile(
    sidecarPath,
    `${JSON.stringify(proposed.sidecar, null, 2)}\n`,
    "utf8",
  );
};

const resolvedThreadSidecar = async (
  plan: HousePlan,
  sidecarPath: string,
): Promise<{ sidecarBytes: Buffer }> => {
  const created = unwrapEither(
    createThread(
      plan,
      emptySidecar(plan.revision),
      { target: { kind: "plan" }, text: "Keep this thread" },
      fixedClock(),
    ),
  );
  const resolved = unwrapEither(
    changeThreadStatus(
      plan,
      created.sidecar,
      { threadId: created.thread.id, action: "resolve", actor: "owner" },
      fixedClock(),
    ),
  );
  const bytes = Buffer.from(
    `${JSON.stringify(resolved.sidecar, null, 2)}\n`,
    "utf8",
  );
  await writeFile(sidecarPath, bytes);
  return { sidecarBytes: bytes };
};

const approvedProposalSidecar = async (
  plan: HousePlan,
  sidecarPath: string,
): Promise<void> => {
  const created = unwrapEither(
    createThread(
      plan,
      emptySidecar(plan.revision),
      { target: { kind: "plan" }, text: "Review the sofa" },
      fixedClock(),
    ),
  );
  const proposed = unwrapEither(
    proposeChanges(
      plan,
      created.sidecar,
      {
        threadId: created.thread.id,
        rawOperations: sofaRelabelOperations("Approved sofa"),
        expectedRevision: plan.revision,
        message: "Change the sofa",
      },
      fixedClock(),
    ),
  );
  const decided = unwrapEither(
    decideProposal(
      plan,
      proposed.sidecar,
      { threadId: created.thread.id, decision: "approve", actor: "owner" },
      fixedClock(),
    ),
  );
  await writeFile(
    sidecarPath,
    `${JSON.stringify(decided.sidecar, null, 2)}\n`,
    "utf8",
  );
};

type Fixture = Readonly<{
  directory: string;
  dom: ServedProject;
  cabin: ServedProject;
  domPath: string;
  cabinPath: string;
  domVersionsDir: string;
  cabinVersionsDir: string;
}>;

const makeFixture = async (): Promise<Fixture> => {
  const directory = await makeTempDirectory("house-plan-versions-serve-");
  const domPath = join(directory, "dom.houseplan.json");
  const cabinPath = join(directory, "cabin.houseplan.json");
  const domVersionsDir = join(directory, "dom-versions");
  const cabinVersionsDir = join(directory, "cabin-versions");
  await savePlan(domPath, groundPlan());
  await savePlan(cabinPath, twoStoreyPlan());
  const dom: ServedProject = {
    slug: "dom",
    name: "Dom",
    agentLabel: "Claude",
    paths: { ...planPathSet(domPath), versionsDir: domVersionsDir },
  };
  const cabin: ServedProject = {
    slug: "cabin",
    name: "Cabin",
    agentLabel: "Codex",
    paths: { ...planPathSet(cabinPath), versionsDir: cabinVersionsDir },
  };
  return {
    directory,
    dom,
    cabin,
    domPath,
    cabinPath,
    domVersionsDir,
    cabinVersionsDir,
  };
};

describe("registry project version HTTP endpoints", () => {
  it("lists, saves and reverts through the project runtime paths without touching live files on save", async () => {
    const fixture = await makeFixture();
    const server = await startCommentsServer({
      versions: versionsServicePort,
      projects: [fixture.dom, fixture.cabin],
      port: 0,
    });
    try {
      const base = "/api/projects/dom/versions";
      const initial = await send(server.port, base);
      expect(initial.status).toBe(200);
      expect(JSON.parse(initial.body)).toMatchObject({
        ok: true,
        type: "versions.list",
        data: { versionsDir: fixture.domVersionsDir, versions: [] },
      });

      const planBefore = await readFile(fixture.domPath);
      const cabinPlanBefore = await readFile(fixture.cabinPath);
      const saved = await postJson(server.port, base, {
        action: "save",
        label: "Before kitchen",
      });
      expect(saved.status).toBe(200);
      const savedBody = JSON.parse(saved.body) as {
        ok: boolean;
        type: string;
        data: {
          id: string;
          versionDir: string;
          manifest: { label?: string; planRevision: number };
        };
      };
      expect(savedBody).toMatchObject({
        ok: true,
        type: "versions.saved",
        data: {
          manifest: { label: "Before kitchen", planRevision: 1 },
        },
      });
      expect(savedBody.data.versionDir).toBe(
        join(fixture.domVersionsDir, savedBody.data.id),
      );
      expect((await readFile(fixture.domPath)).equals(planBefore)).toBe(true);
      await expect(
        readFile(`${fixture.domPath}.comments.json`, "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });

      const listed = await send(server.port, base);
      expect(JSON.parse(listed.body)).toMatchObject({
        ok: true,
        type: "versions.list",
        data: {
          versions: [
            {
              id: savedBody.data.id,
              label: "Before kitchen",
              planRevision: 1,
            },
          ],
        },
      });
      const cabinList = await send(server.port, "/api/projects/cabin/versions");
      expect(JSON.parse(cabinList.body)).toMatchObject({
        ok: true,
        data: { versionsDir: fixture.cabinVersionsDir, versions: [] },
      });
      expect((await readFile(fixture.cabinPath)).equals(cabinPlanBefore)).toBe(
        true,
      );
    } finally {
      await server.close();
    }
  });

  it("reverts as a forward revision, keeps the sidecar byte-for-byte unchanged and isolates the other project", async () => {
    const fixture = await makeFixture();
    const domPlan = JSON.parse(
      await readFile(fixture.domPath, "utf8"),
    ) as HousePlan;
    const { sidecarBytes } = await resolvedThreadSidecar(
      domPlan,
      fixture.dom.paths.sidecarPath,
    );
    const cabinPlanBefore = await readFile(fixture.cabinPath);
    const cabinSidecarBefore = await readFile(
      fixture.cabin.paths.sidecarPath,
    ).catch(() => null);
    const server = await startCommentsServer({
      versions: versionsServicePort,
      projects: [fixture.dom, fixture.cabin],
      port: 0,
    });
    try {
      const base = "/api/projects/dom/versions";
      const saved = await postJson(server.port, base, {
        action: "save",
        label: "Baseline",
      });
      const versionId = (JSON.parse(saved.body) as { data: { id: string } })
        .data.id;

      const changed = applyRelabel(domPlan, "Moved sofa");
      await writePlanContent(fixture.domPath, changed);
      await writeFile(fixture.dom.paths.sidecarPath, sidecarBytes);

      const reverted = await postJson(server.port, base, {
        action: "revert",
        versionId,
        expectedRevision: changed.revision,
      });
      expect(reverted.status).toBe(200);
      const revertBody = JSON.parse(reverted.body) as {
        ok: boolean;
        type: string;
        data: {
          versionId: string;
          fromRevision: number;
          toRevision: number;
          planRevision: number;
          auditNote: { type: string; fromRevision: number; toRevision: number };
          auditNotePath: string;
        };
      };
      expect(revertBody).toMatchObject({
        ok: true,
        type: "versions.reverted",
        data: {
          versionId,
          fromRevision: 2,
          toRevision: 3,
          planRevision: 3,
          auditNote: {
            type: "version.reverted",
            fromRevision: 2,
            toRevision: 3,
          },
        },
      });
      const restored = JSON.parse(
        await readFile(fixture.domPath, "utf8"),
      ) as HousePlan;
      expect(restored.revision).toBe(3);
      expect(restored).toEqual({ ...domPlan, revision: 3 });
      expect(
        (await readFile(fixture.dom.paths.sidecarPath)).equals(sidecarBytes),
      ).toBe(true);
      const auditNote = JSON.parse(
        await readFile(revertBody.data.auditNotePath, "utf8"),
      );
      expect(auditNote).toMatchObject({
        type: "version.reverted",
        versionId,
        fromRevision: 2,
        toRevision: 3,
      });
      expect(revertBody.data.auditNotePath).toContain("/reverts/");
      expect(revertBody.data.auditNotePath).toMatch(/\.json$/u);

      expect((await readFile(fixture.cabinPath)).equals(cabinPlanBefore)).toBe(
        true,
      );
      if (cabinSidecarBefore === null) {
        await expect(
          readFile(fixture.cabin.paths.sidecarPath, "utf8"),
        ).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        expect(
          (await readFile(fixture.cabin.paths.sidecarPath)).equals(
            cabinSidecarBefore,
          ),
        ).toBe(true);
      }
    } finally {
      await server.close();
    }
  });

  it("returns structured errors for stale revisions, proposals, corrupt snapshots, unknown ids and unsafe ids", async () => {
    const fixture = await makeFixture();
    const server = await startCommentsServer({
      versions: versionsServicePort,
      projects: [fixture.dom, fixture.cabin],
      port: 0,
    });
    try {
      const base = "/api/projects/dom/versions";
      const initial = groundPlan();
      const saved = await postJson(server.port, base, { action: "save" });
      const versionId = (
        JSON.parse(saved.body) as { data: { id: string; versionDir: string } }
      ).data.id;
      const savedData = (
        JSON.parse(saved.body) as { data: { versionDir: string } }
      ).data;

      const stale = await postJson(server.port, base, {
        action: "revert",
        versionId,
        expectedRevision: 99,
      });
      expect(stale.status).toBe(409);
      expect(JSON.parse(stale.body)).toMatchObject({
        ok: false,
        error: { type: "revision_conflict" },
      });
      expect(
        (await readFile(fixture.domPath, "utf8")).includes('"revision": 1'),
      ).toBe(true);

      await pendingProposalSidecar(initial, fixture.dom.paths.sidecarPath);
      const blockedByPending = await postJson(server.port, base, {
        action: "revert",
        versionId,
        expectedRevision: 1,
      });
      expect(blockedByPending.status).toBe(400);
      expect(JSON.parse(blockedByPending.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
      expect(JSON.parse(blockedByPending.body).error.message).toMatch(
        /pending|approved/iu,
      );
      expect(
        (await readFile(fixture.domPath, "utf8")).includes('"revision": 1'),
      ).toBe(true);

      await approvedProposalSidecar(initial, fixture.dom.paths.sidecarPath);
      const blockedByApproved = await postJson(server.port, base, {
        action: "revert",
        versionId,
        expectedRevision: 1,
      });
      expect(blockedByApproved.status).toBe(400);
      expect(JSON.parse(blockedByApproved.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });

      await writeFile(fixture.dom.paths.sidecarPath, "", "utf8");
      await rm(fixture.dom.paths.sidecarPath, { force: true });
      await writeFile(
        join(savedData.versionDir, "plan.houseplan.json"),
        '{"tampered": true}\n',
        "utf8",
      );
      const tampered = await postJson(server.port, base, {
        action: "revert",
        versionId,
        expectedRevision: 1,
      });
      expect(tampered.status).toBe(400);
      expect(JSON.parse(tampered.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
      expect(
        (await readFile(fixture.domPath, "utf8")).includes('"revision": 1'),
      ).toBe(true);

      const unknown = await postJson(server.port, base, {
        action: "revert",
        versionId: "20260101T000000000Z-missing",
        expectedRevision: 1,
      });
      expect(unknown.status).toBe(404);
      expect(JSON.parse(unknown.body)).toMatchObject({
        ok: false,
        error: { type: "not_found" },
      });

      const unsafe = await postJson(server.port, base, {
        action: "revert",
        versionId: "../../etc/passwd",
        expectedRevision: 1,
      });
      expect(unsafe.status).toBe(400);
      expect(JSON.parse(unsafe.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });

      const badAction = await postJson(server.port, base, { action: "delete" });
      expect(badAction.status).toBe(400);
      expect(JSON.parse(badAction.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });

      const badHost = await send(server.port, base, {
        headers: { host: "example.com" },
      });
      expect(badHost.status).toBe(403);
      const badOrigin = await send(server.port, base, {
        headers: { origin: "http://example.com" },
      });
      expect(badOrigin.status).toBe(403);
    } finally {
      await server.close();
    }
  });
});

describe("single-plan mode version HTTP endpoints", () => {
  it("exposes /api/versions list, save and revert using the single-plan runtime", async () => {
    const fixture = await makeFixture();
    const paths = commentsPathsFor(fixture.domPath);
    const versionsDir = join(fixture.directory, "single-versions");
    const server = await startCommentsServer({
      versions: versionsServicePort,
      paths,
      versionsDir,
      port: 0,
    });
    try {
      const initial = await send(server.port, "/api/versions");
      expect(initial.status).toBe(200);
      expect(JSON.parse(initial.body)).toMatchObject({
        ok: true,
        type: "versions.list",
        data: { versionsDir, versions: [] },
      });

      const saved = await postJson(server.port, "/api/versions", {
        action: "save",
        label: "Single plan snapshot",
      });
      expect(saved.status).toBe(200);
      const savedBody = JSON.parse(saved.body) as {
        data: { id: string; versionDir: string };
      };
      expect(savedBody.data.versionDir).toBe(
        join(versionsDir, savedBody.data.id),
      );

      const changed = applyRelabel(groundPlan(), "Changed sofa");
      await writePlanContent(fixture.domPath, changed);
      const reverted = await postJson(server.port, "/api/versions", {
        action: "revert",
        versionId: savedBody.data.id,
        expectedRevision: changed.revision,
      });
      expect(reverted.status).toBe(200);
      expect(JSON.parse(reverted.body)).toMatchObject({
        ok: true,
        type: "versions.reverted",
        data: { versionId: savedBody.data.id, toRevision: 3 },
      });

      const page = await send(server.port, "/");
      expect(page.status).toBe(200);
      expect(page.body).toContain('"versionsApi":"/api/versions"');
      expect(page.body).not.toContain('id="project-switcher"');
      expect(page.body).toContain('data-filter="history"');

      const scoped = await send(server.port, "/api/projects/dom/versions");
      expect(scoped.status).toBe(404);

      const missing = await postJson(server.port, "/api/versions", {
        action: "revert",
        versionId: "20260101T000000000Z-missing",
        expectedRevision: 1,
      });
      expect(missing.status).toBe(404);
    } finally {
      await server.close();
    }
  });
});
