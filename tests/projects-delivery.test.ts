import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commentsPathsFor,
  createCommentOnDisk,
  type ServedProject,
  setWebhookOnDisk,
  startCommentsServer,
  WatcherRegistration,
} from "../src/modules/comments/index.js";
import { savePlan } from "../src/modules/filesystem/plan-file.js";
import { planPathSet } from "../src/modules/projects/index.js";
import { groundPlan, twoStoreyPlan } from "./comments-fixture.js";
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

type Fixture = Readonly<{
  directory: string;
  dom: ServedProject;
  cabin: ServedProject;
  domPath: string;
  cabinPath: string;
}>;

const makeFixture = async (): Promise<Fixture> => {
  const directory = await makeTempDirectory("house-plan-projects-serve-");
  const domPath = join(directory, "dom.houseplan.json");
  const cabinPath = join(directory, "cabin.houseplan.json");
  await savePlan(domPath, groundPlan());
  await savePlan(cabinPath, twoStoreyPlan());
  const dom: ServedProject = {
    slug: "dom",
    name: "Dom",
    agentLabel: "Claude",
    paths: planPathSet(domPath),
  };
  const cabin: ServedProject = {
    slug: "cabin",
    name: "Cabin",
    agentLabel: "Codex",
    paths: planPathSet(cabinPath),
  };
  return { directory, dom, cabin, domPath, cabinPath };
};

describe("registry-aware comments serve", () => {
  it("redirects / to the active or first project and serves project-scoped pages and state", async () => {
    const fixture = await makeFixture();
    const server = await startCommentsServer({
      versions: versionsServicePort,
      projects: [fixture.dom, fixture.cabin],
      activeProject: "cabin",
      port: 0,
    });
    try {
      const root = await send(server.port, "/");
      expect(root.status).toBe(302);
      expect(root.headers.location).toBe("/p/cabin/");

      const page = await send(server.port, "/p/cabin/");
      expect(page.status).toBe(200);
      expect(String(page.headers["content-type"])).toContain("text/html");
      expect(page.body).toContain('data-house-plan-viewer="1"');
      expect(page.body).toContain('id="project-switcher"');
      expect(page.body).toContain('href="/p/dom/"');
      expect(page.body).toContain("Codex");
      expect(page.body).toContain("landing");
      expect(page.body).toContain(
        '"versionsApi":"/api/projects/cabin/versions"',
      );
      expect(page.body).toContain('"planApi":"/api/projects/cabin/plan"');
      expect(page.body).toContain('data-filter="history"');

      const domPage = await send(server.port, "/p/dom/");
      expect(domPage.status).toBe(200);
      expect(domPage.body).toContain('"planApi":"/api/projects/dom/plan"');

      const cabinPlan = await send(server.port, "/api/projects/cabin/plan");
      expect(cabinPlan.status).toBe(200);
      const cabinPlanBody = JSON.parse(cabinPlan.body) as {
        ok: boolean;
        type: string;
        data: {
          planRevision: number;
          levels: Array<{ id: string; name: string; svg: string }>;
          scene3d: { storeys: Array<{ levelId: string }> };
        };
      };
      expect(cabinPlanBody.ok).toBe(true);
      expect(cabinPlanBody.type).toBe("plan.view");
      expect(cabinPlanBody.data.levels.map((level) => level.name)).toEqual([
        "ground",
        "upper",
      ]);
      expect(cabinPlanBody.data.scene3d.storeys).toHaveLength(2);

      const domPlanBefore = JSON.parse(
        (await send(server.port, "/api/projects/dom/plan")).body,
      ) as {
        data: {
          planRevision: number;
          levels: Array<{ svg: string }>;
        };
      };
      const domPlan = groundPlan();
      await savePlan(fixture.domPath, {
        ...domPlan,
        revision: domPlan.revision + 1,
      });
      const domPlanAfter = JSON.parse(
        (await send(server.port, "/api/projects/dom/plan")).body,
      ) as {
        data: {
          planRevision: number;
          levels: Array<{ svg: string }>;
        };
      };
      expect(domPlanAfter.data.planRevision).toBe(domPlan.revision + 1);
      expect(domPlanBefore.data.planRevision).toBe(domPlan.revision);
      expect(domPlanAfter.data.levels[0]?.svg).toBeTruthy();
      const missing = await send(server.port, "/api/projects/missing/plan");
      expect(missing.status).toBe(404);
      expect(domPage.body).toContain("living");
      expect(domPage.body).not.toContain("landing");
      expect(domPage.body).toContain('href="/p/cabin/"');

      const state = await send(server.port, "/api/projects/cabin/comments");
      expect(state.status).toBe(200);
      expect(JSON.parse(state.body)).toMatchObject({
        ok: true,
        data: { watcherConnected: false, threads: [] },
      });

      const missingPage = await send(server.port, "/p/missing/");
      expect(missingPage.status).toBe(404);
      expect(JSON.parse(missingPage.body)).toMatchObject({
        ok: false,
        error: { type: "not_found" },
      });

      const missingApi = await send(
        server.port,
        "/api/projects/missing/comments",
      );
      expect(missingApi.status).toBe(404);
      expect(JSON.parse(missingApi.body)).toMatchObject({
        ok: false,
        error: { type: "not_found" },
      });
    } finally {
      await server.close();
    }
  });

  it("embeds only the active project's instructions and minimises switcher state", async () => {
    const fixture = await makeFixture();
    const server = await startCommentsServer({
      versions: versionsServicePort,
      projects: [
        { ...fixture.dom, agentInstructions: "DOM ONLY INSTRUCTIONS" },
        { ...fixture.cabin, agentInstructions: "CABIN ONLY INSTRUCTIONS" },
      ],
      port: 0,
    });
    try {
      const cabinPage = await send(server.port, "/p/cabin/");
      expect(cabinPage.status).toBe(200);
      expect(cabinPage.body).toContain("CABIN ONLY INSTRUCTIONS");
      expect(cabinPage.body).not.toContain("DOM ONLY INSTRUCTIONS");
      const marker = 'id="house-plan-state">';
      const start = cabinPage.body.indexOf(marker);
      const end = cabinPage.body.indexOf("</script>", start);
      const state = JSON.parse(
        cabinPage.body.slice(start + marker.length, end),
      ) as {
        project: Record<string, unknown>;
        projects: Record<string, unknown>[];
        watcherPrompt: string;
      };
      expect(state.projects).toEqual([
        { slug: "dom", name: "Dom", agentLabel: "Claude" },
        { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
      ]);
      expect(state.project).toMatchObject({
        slug: "cabin",
        name: "Cabin",
        agentLabel: "Codex",
        agentInstructions: "CABIN ONLY INSTRUCTIONS",
      });
      expect(state.project).not.toHaveProperty("paths");
      expect(state.project).not.toHaveProperty("webhookFallback");
      expect(state.watcherPrompt).toContain("CABIN ONLY INSTRUCTIONS");
      expect(state.watcherPrompt).not.toContain("DOM ONLY INSTRUCTIONS");

      const domPage = await send(server.port, "/p/dom/");
      expect(domPage.status).toBe(200);
      expect(domPage.body).toContain("DOM ONLY INSTRUCTIONS");
      expect(domPage.body).not.toContain("CABIN ONLY INSTRUCTIONS");
    } finally {
      await server.close();
    }
  });

  it("redirects / to the first project when no active project is selected", async () => {
    const fixture = await makeFixture();
    const server = await startCommentsServer({
      versions: versionsServicePort,
      projects: [fixture.dom, fixture.cabin],
      port: 0,
    });
    try {
      const root = await send(server.port, "/");
      expect(root.status).toBe(302);
      expect(root.headers.location).toBe("/p/dom/");
    } finally {
      await server.close();
    }
  });
});

describe("registry server security and watcher isolation", () => {
  it("keeps loopback Host/Origin checks and per-project asset boundaries on project routes", async () => {
    const fixture = await makeFixture();
    const webhookUrl = "http://127.0.0.1:8787/private-hook";
    await setWebhookOnDisk(commentsPathsFor(fixture.domPath), {
      url: webhookUrl,
      allowRemote: false,
    });
    const server = await startCommentsServer({
      versions: versionsServicePort,
      projects: [
        {
          ...fixture.dom,
          webhookFallback: { url: webhookUrl, allowRemote: false },
        },
        fixture.cabin,
      ],
      port: 0,
    });
    try {
      const badHost = await send(server.port, "/api/projects/dom/comments", {
        headers: { host: "example.com" },
      });
      expect(badHost.status).toBe(403);
      const badOrigin = await send(server.port, "/api/projects/dom/comments", {
        headers: { origin: "http://example.com" },
      });
      expect(badOrigin.status).toBe(403);
      const crossPort = await send(server.port, "/api/projects/dom/comments", {
        headers: { origin: "http://127.0.0.1:9999" },
      });
      expect(crossPort.status).toBe(403);
      const sameOrigin = await send(server.port, "/api/projects/dom/comments", {
        headers: { origin: `http://127.0.0.1:${server.port}` },
      });
      expect(sameOrigin.status).toBe(200);

      await mkdir(fixture.dom.paths.assetsDir, { recursive: true });
      await writeFile(
        join(fixture.dom.paths.assetsDir, "dom-only.png"),
        Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      );
      const served = await send(
        server.port,
        "/api/projects/dom/assets/dom-only.png",
      );
      expect(served.status).toBe(200);
      expect(String(served.headers["content-type"])).toBe("image/png");
      const otherProjectAsset = await send(
        server.port,
        "/api/projects/cabin/assets/dom-only.png",
      );
      expect(otherProjectAsset.status).toBe(404);
      const invalidName = await send(
        server.port,
        "/api/projects/dom/assets/..%2Fsecret.png",
      );
      expect(invalidName.status).toBe(400);
      expect(JSON.parse(invalidName.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
      const notPng = await send(
        server.port,
        "/api/projects/dom/assets/secret.txt",
      );
      expect(notPng.status).toBe(400);

      const page = await send(server.port, "/p/dom/");
      expect(page.status).toBe(200);
      expect(page.body).not.toContain(webhookUrl);
      expect(page.body).not.toContain("webhookUrl");
      expect(page.body).not.toContain("private-hook");

      const legacyApi = await send(server.port, "/api/comments");
      expect(legacyApi.status).toBe(404);
      expect(JSON.parse(legacyApi.body)).toMatchObject({
        ok: false,
        error: { type: "not_found" },
      });
      const legacyWatcher = await send(server.port, "/api/watcher", {
        method: "POST",
      });
      expect(legacyWatcher.status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it("isolates watcher presence, delivered cursors, scope/slug mismatches and stopping one watcher", async () => {
    const fixture = await makeFixture();
    const server = await startCommentsServer({
      versions: versionsServicePort,
      projects: [fixture.dom, fixture.cabin],
      port: 0,
    });
    const domPaths = commentsPathsFor(fixture.domPath);
    const cabinPaths = commentsPathsFor(fixture.cabinPath);
    const domWatcher = new WatcherRegistration(domPaths, server.port, {
      projectSlug: "dom",
    });
    const cabinWatcher = new WatcherRegistration(cabinPaths, server.port, {
      projectSlug: "cabin",
    });
    const signal = new AbortController().signal;
    const state = async (slug: string) => {
      const result = await send(server.port, `/api/projects/${slug}/comments`);
      expect(result.status).toBe(200);
      return (
        JSON.parse(result.body) as {
          data: {
            watcherConnected: boolean;
            watcherDeliveredSeq: number | null;
          };
        }
      ).data;
    };
    try {
      await domWatcher.heartbeat(signal);
      expect(await state("dom")).toMatchObject({
        watcherConnected: true,
        watcherDeliveredSeq: null,
      });
      expect(await state("cabin")).toMatchObject({
        watcherConnected: false,
        watcherDeliveredSeq: null,
      });
      await domWatcher.reportDelivered(4, signal);
      expect(await state("dom")).toMatchObject({
        watcherConnected: true,
        watcherDeliveredSeq: 4,
      });
      expect((await state("cabin")).watcherDeliveredSeq).toBeNull();

      await cabinWatcher.heartbeat(signal);
      expect(await state("cabin")).toMatchObject({
        watcherConnected: true,
        watcherDeliveredSeq: null,
      });

      domWatcher.close();
      await vi.waitFor(async () => {
        expect((await state("dom")).watcherConnected).toBe(false);
      });
      expect((await state("dom")).watcherConnected).toBe(false);
      expect((await state("cabin")).watcherConnected).toBe(true);

      const mismatchedScope = new WatcherRegistration(cabinPaths, server.port, {
        projectSlug: "dom",
      });
      const mismatchedSlug = new WatcherRegistration(domPaths, server.port, {
        projectSlug: "missing",
      });
      try {
        await expect(mismatchedScope.heartbeat(signal)).rejects.toMatchObject({
          type: "invalid_input",
        });
        await expect(mismatchedSlug.heartbeat(signal)).rejects.toMatchObject({
          type: "invalid_input",
        });
      } finally {
        mismatchedScope.close();
        mismatchedSlug.close();
      }
      expect((await state("dom")).watcherConnected).toBe(false);
      expect((await state("cabin")).watcherConnected).toBe(true);
    } finally {
      domWatcher.close();
      cabinWatcher.close();
      await server.close();
    }
  });

  it("keeps project sidecars, mutation queues and watcher gating isolated per project", async () => {
    const fixture = await makeFixture();
    const server = await startCommentsServer({
      versions: versionsServicePort,
      projects: [fixture.dom, fixture.cabin],
      port: 0,
    });
    const domWatcher = new WatcherRegistration(
      commentsPathsFor(fixture.domPath),
      server.port,
      { projectSlug: "dom" },
    );
    const cabinWatcher = new WatcherRegistration(
      commentsPathsFor(fixture.cabinPath),
      server.port,
      { projectSlug: "cabin" },
    );
    const signal = new AbortController().signal;
    const create = (slug: string, text: string) =>
      send(server.port, `/api/projects/${slug}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          target: { kind: "plan" },
          text,
          author: "owner",
        }),
      });
    try {
      await domWatcher.heartbeat(signal);
      const missingCabinWatcher = await create("cabin", "cabin no watcher");
      expect(missingCabinWatcher.status).toBe(503);
      const [domOne, domTwo] = await Promise.all([
        create("dom", "dom first"),
        create("dom", "dom second"),
      ]);
      expect(domOne.status).toBe(201);
      expect(domTwo.status).toBe(201);

      await cabinWatcher.heartbeat(signal);
      const cabin = await create("cabin", "cabin only");
      expect(cabin.status).toBe(201);

      const domSidecar = JSON.parse(
        await readFile(fixture.dom.paths.sidecarPath, "utf8"),
      ) as {
        threads: Array<{ messages: Array<{ text: string }> }>;
      };
      const cabinSidecar = JSON.parse(
        await readFile(fixture.cabin.paths.sidecarPath, "utf8"),
      ) as {
        threads: Array<{ messages: Array<{ text: string }> }>;
      };
      const domTexts = domSidecar.threads.flatMap((thread) =>
        thread.messages.map((message) => message.text),
      );
      const cabinTexts = cabinSidecar.threads.flatMap((thread) =>
        thread.messages.map((message) => message.text),
      );
      expect(domTexts.sort()).toEqual(["dom first", "dom second"]);
      expect(cabinTexts).toEqual(["cabin only"]);
      expect(domTexts).not.toContain("cabin only");
      expect(cabinTexts).not.toContain("dom first");

      const domState = JSON.parse(
        (await send(server.port, "/api/projects/dom/comments")).body,
      ) as { data: { threads: unknown[]; planRevision: number } };
      const cabinState = JSON.parse(
        (await send(server.port, "/api/projects/cabin/comments")).body,
      ) as { data: { threads: unknown[]; planRevision: number } };
      expect(domState.data.threads).toHaveLength(2);
      expect(cabinState.data.threads).toHaveLength(1);
      expect(domState.data.planRevision).toBe(1);
      expect(cabinState.data.planRevision).toBe(1);

      // Direct disk mutations stay visible only to their own project route.
      await createCommentOnDisk(commentsPathsFor(fixture.domPath), {
        target: { kind: "plan" },
        text: "dom disk",
      });
      const cabinAfterDom = JSON.parse(
        await readFile(fixture.cabin.paths.sidecarPath, "utf8"),
      ) as { threads: unknown[] };
      expect(cabinAfterDom.threads).toHaveLength(1);
    } finally {
      domWatcher.close();
      cabinWatcher.close();
      await server.close();
    }
  });
});

describe("single-plan mode shares the project runtime aggregate", () => {
  it("keeps legacy routes and a non-switching project title in --project single-plan mode", async () => {
    const fixture = await makeFixture();
    const paths = commentsPathsFor(fixture.domPath);
    const server = await startCommentsServer({
      versions: versionsServicePort,
      paths,
      versionsDir: fixture.dom.paths.versionsDir,
      project: {
        slug: "dom",
        name: "Dom",
        agentLabel: "Claude",
        agentInstructions: "Keep metric units",
      },
      port: 0,
    });
    const watcher = new WatcherRegistration(paths, server.port, {
      projectSlug: "dom",
    });
    try {
      const page = await send(server.port, "/");
      expect(page.status).toBe(200);
      expect(page.body).toContain('data-house-plan-viewer="1"');
      expect(page.body).not.toContain('id="project-switcher"');
      expect(page.body).toContain("<strong>Dom</strong>");
      expect(page.body).toContain("Claude");
      expect(page.body).toContain('"versionsApi":"/api/versions"');
      expect(page.body).toContain('data-filter="history"');
      expect(page.body).not.toContain('href="/p/');

      await watcher.heartbeat(new AbortController().signal);
      const state = await send(server.port, "/api/comments");
      expect(state.status).toBe(200);
      expect(JSON.parse(state.body)).toMatchObject({
        ok: true,
        data: { watcherConnected: true },
      });
      const versions = await send(server.port, "/api/versions");
      expect(versions.status).toBe(200);
      expect(JSON.parse(versions.body)).toMatchObject({
        ok: true,
        type: "versions.list",
        data: { versions: [] },
      });
      const missingScopedApi = await send(
        server.port,
        "/api/projects/dom/comments",
      );
      expect(missingScopedApi.status).toBe(404);
      const missingScopedVersions = await send(
        server.port,
        "/api/projects/dom/versions",
      );
      expect(missingScopedVersions.status).toBe(404);
    } finally {
      watcher.close();
      await server.close();
    }
  });
});

describe("project-scoped area drawing comments", () => {
  it("rasterizes drawings under the project's comments assets and serves project-scoped asset routes", async () => {
    const fixture = await makeFixture();
    const server = await startCommentsServer({
      versions: versionsServicePort,
      projects: [fixture.dom, fixture.cabin],
      port: 0,
    });
    const domPaths = commentsPathsFor(fixture.domPath);
    const watcher = new WatcherRegistration(domPaths, server.port, {
      projectSlug: "dom",
    });
    try {
      await watcher.heartbeat(new AbortController().signal);
      const domPlan = JSON.parse(await readFile(fixture.domPath, "utf8")) as {
        levels: Array<{ id: string }>;
      };
      const levelId = domPlan.levels[0]?.id ?? "";
      const drawing = {
        strokes: [
          {
            points: [
              { x: 150, y: 140 },
              { x: 220, y: 180 },
            ],
          },
        ],
      };
      const created = await send(server.port, "/api/projects/dom/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          target: {
            kind: "area",
            levelId,
            boundsCm: { x: 100, y: 100, width: 300, height: 200 },
          },
          text: "Dom drawn area",
          author: "owner",
          drawing,
        }),
      });
      expect(created.status, created.body).toBe(201);
      const body = JSON.parse(created.body) as {
        data: {
          thread: {
            messages: Array<{ attachment?: string; drawing?: unknown }>;
          };
        };
      };
      const message = body.data.thread.messages[0];
      expect(message?.drawing).toEqual(drawing);
      const attachment = message?.attachment ?? "";
      expect(attachment).toMatch(/^note-/u);
      const assetPath = join(domPaths.assetsDir, attachment);
      expect(existsSync(assetPath)).toBe(true);
      expect((await readFile(assetPath)).subarray(0, 8).toString("hex")).toBe(
        "89504e470d0a1a0a",
      );
      const asset = await send(
        server.port,
        `/api/projects/dom/assets/${attachment}`,
      );
      expect(asset.status).toBe(200);
      expect(String(asset.headers["content-type"])).toBe("image/png");
      expect(asset.body).toContain("PNG");
      const cabinAsset = await send(
        server.port,
        `/api/projects/cabin/assets/${attachment}`,
      );
      expect(cabinAsset.status).toBe(404);

      const invalid = await send(server.port, "/api/projects/dom/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          target: {
            kind: "area",
            levelId,
            boundsCm: { x: 100, y: 100, width: 300, height: 200 },
          },
          text: "Bad drawn area",
          author: "owner",
          drawing: { strokes: [{ points: [{ x: 600, y: 500 }] }] },
        }),
      });
      expect(invalid.status).toBe(400);
      expect(JSON.parse(invalid.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
    } finally {
      watcher.close();
      await server.close();
    }
  });
});
