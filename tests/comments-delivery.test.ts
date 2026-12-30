import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Either from "effect/Either";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyProposalOnDisk,
  type CommentEvent,
  type CommentSidecar,
  clearWebhook,
  commentsPathsFor,
  configureWebhook,
  createCommentOnDisk,
  deliverWebhook,
  emptySidecar,
  proposeCommentOnDisk,
  replyToCommentOnDisk,
  startCommentsServer,
  validateWebhookUrl,
  WatcherRegistration,
  watchComments,
  webhookEnvelope,
} from "../src/modules/comments/index.js";
import {
  loadSidecarFile,
  saveSidecarFile,
  writeCommentAsset,
} from "../src/modules/comments/store.js";
import { savePlan } from "../src/modules/filesystem/plan-file.js";
import { groundPlan, threadId } from "./comments-fixture.js";
import { versionsServicePort } from "./versions-port.js";

type JsonResult = Readonly<{
  status: number;
  headers: Record<string, unknown>;
  body: string;
  raw: Buffer;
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
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<JsonResult> =>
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
          const raw = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: raw.toString("utf8"),
            raw,
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });

const expectOk = <T, E extends Readonly<{ message: string }>>(
  result: Either.Either<T, E>,
): T => {
  if (Either.isLeft(result)) throw new Error(result.left.message);
  return result.right;
};

const expectInvalid = <E, A>(result: Either.Either<A, E>): void => {
  expect(Either.isLeft(result)).toBe(true);
};

const startReceiver = async (
  responder: (
    body: string,
    requestIndex: number,
  ) => Readonly<{
    status: number;
    body?: string;
    headers?: Record<string, string>;
  }>,
) => {
  const received: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      received.push(body);
      const response = responder(body, received.length);
      res.writeHead(response.status, {
        "content-type": "application/json",
        ...(response.headers ?? {}),
      });
      res.end(response.body ?? "{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/hook`,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
};

describe("webhook registration and non-fatal delivery", () => {
  it("validates URL protocols and loopback hosts unless allowRemote is set", () => {
    expectInvalid(validateWebhookUrl("ftp://127.0.0.1/hook"));
    expectInvalid(validateWebhookUrl("not a url"));
    expectInvalid(validateWebhookUrl("http://192.168.1.10/hook"));
    expectOk(validateWebhookUrl("http://127.0.0.1:9000/hook"));
    expectOk(validateWebhookUrl("http://localhost:9000/hook"));
    expectInvalid(validateWebhookUrl("https://example.com/hook"));
    expect(
      expectOk(validateWebhookUrl("https://example.com/hook", true))
        .allowRemote,
    ).toBe(true);
  });

  it("persists, shows and clears webhook registration in the sidecar", () => {
    const configured = expectOk(
      configureWebhook(emptySidecar(1), "http://127.0.0.1:9000/hook"),
    );
    expect(configured.sidecar.webhook).toEqual({
      url: "http://127.0.0.1:9000/hook",
      allowRemote: false,
    });
    expect("webhook" in clearWebhook(configured.sidecar)).toBe(false);
  });

  it("retries once on 5xx, sends the event envelope and never throws when unreachable", async () => {
    const receiver = await startReceiver((_body, index) => ({
      status: index === 1 ? 500 : 200,
    }));
    const event: CommentEvent = {
      seq: 3,
      type: "thread.replied",
      threadId: threadId("t1"),
      createdAt: "2026-01-01T00:00:00.000Z",
      planRevision: 2,
    };
    const envelope = webhookEnvelope(event, 2);
    const delivered = await deliverWebhook(
      { url: receiver.url, allowRemote: false },
      envelope,
    );
    expect(delivered).toMatchObject({ attempted: true, ok: true, attempts: 2 });
    expect(receiver.received).toHaveLength(2);
    expect(JSON.parse(receiver.received[0] ?? "{}")).toEqual(envelope);
    await receiver.close();

    const failed = await deliverWebhook(
      { url: "http://127.0.0.1:1/hook", allowRemote: false },
      envelope,
    );
    expect(failed).toMatchObject({ attempted: true, ok: false, attempts: 2 });
    const unattempted = await deliverWebhook(undefined, envelope);
    expect(unattempted).toEqual({ attempted: false, ok: true, attempts: 0 });
  });

  it("refuses a sidecar whose stored webhook URL is not an allowed loopback registration", async () => {
    const directory = await makeTempDirectory("house-plan-webhook-forged-");
    const paths = commentsPathsFor(join(directory, "plan.houseplan.json"));
    await saveSidecarFile(paths.sidecarPath, {
      ...emptySidecar(1),
      webhook: { url: "http://attacker.example/collect", allowRemote: false },
    });
    await expect(loadSidecarFile(paths.sidecarPath)).rejects.toThrow(
      /webhook/i,
    );
  });

  it("refuses redirect responses instead of forwarding event envelopes off loopback", async () => {
    const target = await startReceiver(() => ({ status: 200 }));
    const redirector = await startReceiver(() => ({
      status: 307,
      headers: { location: target.url },
    }));
    try {
      const delivered = await deliverWebhook(
        { url: redirector.url, allowRemote: false },
        { schemaVersion: 1, type: "comment.event", event: { seq: 1 } },
      );
      expect(delivered.ok).toBe(false);
      expect(redirector.received).toHaveLength(2);
      expect(target.received).toHaveLength(0);
    } finally {
      await redirector.close();
      await target.close();
    }
  });

  it("keeps CLI mutations successful when the registered webhook is unreachable", async () => {
    const directory = await makeTempDirectory("house-plan-webhook-fail-");
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const configured = expectOk(
      configureWebhook(emptySidecar(plan.revision), "http://127.0.0.1:1/hook"),
    );
    await saveSidecarFile(paths.sidecarPath, configured.sidecar);
    const created = await createCommentOnDisk(paths, {
      target: {
        kind: "area",
        levelId: plan.levels[0]?.id ?? "",
        boundsCm: { x: 100, y: 100, width: 200, height: 150 },
      },
      text: "hello",
    });
    expect(created.thread.messages).toHaveLength(1);
    expect(created.webhookDelivery.attempted).toBe(true);
    expect(created.webhookDelivery.ok).toBe(false);
    const replied = await replyToCommentOnDisk(paths, {
      threadId: created.thread.id,
      text: "agent reply",
    });
    expect(replied.event.type).toBe("thread.replied");
    expect(replied.webhookDelivery.ok).toBe(false);
  });
});

describe("cursor-based comments watch", () => {
  it("returns immediately for events after since, respects --once and event-type filters", async () => {
    const directory = await makeTempDirectory("house-plan-watch-");
    const paths = commentsPathsFor(join(directory, "plan.houseplan.json"));
    const sidecar: CommentSidecar = {
      ...emptySidecar(2),
      eventSeq: 2,
      events: [
        {
          seq: 1,
          type: "thread.created",
          threadId: threadId("t1"),
          createdAt: "a",
          planRevision: 2,
        },
        {
          seq: 2,
          type: "thread.replied",
          threadId: threadId("t1"),
          createdAt: "b",
          planRevision: 2,
        },
      ],
    };
    await saveSidecarFile(paths.sidecarPath, sidecar);

    const immediate = await watchComments(paths, { since: 0, timeoutMs: 500 });
    expect(immediate).toMatchObject({
      cursor: 2,
      truncated: false,
      timedOut: false,
    });
    expect(immediate.events.map((event) => event.seq)).toEqual([1, 2]);

    const once = await watchComments(paths, {
      since: 2,
      timeoutMs: 5000,
      once: true,
    });
    expect(once).toEqual({
      cursor: 2,
      events: [],
      truncated: false,
      timedOut: true,
    });

    const filtered = await watchComments(paths, {
      since: 0,
      timeoutMs: 500,
      types: ["thread.replied"],
    });
    expect(filtered.events.map((event) => event.seq)).toEqual([2]);

    const noMatch = await watchComments(paths, {
      since: 1,
      timeoutMs: 500,
      once: true,
      types: ["proposal.approved"],
    });
    expect(noMatch).toEqual({
      cursor: 1,
      events: [],
      truncated: false,
      timedOut: true,
    });
  });

  it("wakes promptly when a new event is committed to the sidecar", async () => {
    const directory = await makeTempDirectory("house-plan-watch-wake-");
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const created = await createCommentOnDisk(paths, {
      target: {
        kind: "area",
        levelId: plan.levels[0]?.id ?? "",
        boundsCm: { x: 100, y: 100, width: 200, height: 150 },
      },
      text: "start",
    });
    const since = 1;
    const watching = watchComments(paths, { since, timeoutMs: 5000 });
    await replyToCommentOnDisk(paths, {
      threadId: created.thread.id,
      text: "wake up",
    });
    const result = await watching;
    expect(result.timedOut).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.events.map((event) => event.type)).toEqual([
      "thread.replied",
    ]);
    expect(result.cursor).toBeGreaterThan(since);
  });

  it("flags truncated: true when since precedes the retained 500-event window", async () => {
    const directory = await makeTempDirectory("house-plan-watch-trunc-");
    const paths = commentsPathsFor(join(directory, "plan.houseplan.json"));
    const events: CommentEvent[] = Array.from({ length: 500 }, (_, index) => ({
      seq: 101 + index,
      type: "thread.replied",
      threadId: threadId("t1"),
      createdAt: "now",
      planRevision: 1,
    }));
    await saveSidecarFile(paths.sidecarPath, {
      ...emptySidecar(1),
      eventSeq: 600,
      events,
    });
    const truncated = await watchComments(paths, { since: 50, timeoutMs: 500 });
    expect(truncated).toMatchObject({
      truncated: true,
      timedOut: false,
      cursor: 600,
    });
    expect(truncated.events).toHaveLength(500);
    expect(truncated.events[0]?.seq).toBe(101);
    const boundary = await watchComments(paths, { since: 100, timeoutMs: 500 });
    expect(boundary.truncated).toBe(false);
    expect(boundary.events).toHaveLength(500);
  });

  it("times out cleanly with cursor=since and no events", async () => {
    const directory = await makeTempDirectory("house-plan-watch-timeout-");
    const paths = commentsPathsFor(join(directory, "plan.houseplan.json"));
    await saveSidecarFile(paths.sidecarPath, emptySidecar(1));
    const result = await watchComments(paths, { since: 0, timeoutMs: 120 });
    expect(result).toEqual({
      cursor: 0,
      events: [],
      truncated: false,
      timedOut: true,
    });
  });
});

describe("loopback comments serve", () => {
  const setup = async () => {
    const directory = await makeTempDirectory("house-plan-serve-");
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const server = await startCommentsServer({
      paths,
      versions: versionsServicePort,
      port: 0,
    });
    return { directory, planPath, plan, paths, server };
  };

  it("serves the live HTML viewer and API bound to 127.0.0.1, re-reading disk fresh per request", async () => {
    const { planPath, plan, paths, server } = await setup();
    try {
      expect(server.host).toBe("127.0.0.1");
      const root = await send(server.port, "/");
      expect(root.status).toBe(200);
      expect(String(root.headers["content-type"])).toContain("text/html");
      expect(root.body).toContain("<svg");
      expect(root.body).toContain('data-house-plan-viewer="1"');

      const stateBefore = await send(server.port, "/api/comments");
      expect(stateBefore.status).toBe(200);
      const before = JSON.parse(stateBefore.body) as {
        ok: boolean;
        data: { planRevision: number; threads: unknown[] };
      };
      expect(before.ok).toBe(true);
      expect(before.data.planRevision).toBe(plan.revision);
      expect(before.data.threads).toEqual([]);

      await savePlan(planPath, { ...plan, revision: plan.revision + 1 });
      const stateAfter = await send(server.port, "/api/comments");
      const after = JSON.parse(stateAfter.body) as {
        data: { planRevision: number };
      };
      expect(after.data.planRevision).toBe(plan.revision + 1);
      expect(paths.sidecarPath).toContain(".comments.json");
    } finally {
      await server.close();
    }
  });

  it("includes structured per-level legend data in /api/plan and refreshes it with the plan file", async () => {
    const { planPath, plan, server } = await setup();
    try {
      const readLegend = async () => {
        const response = await send(server.port, "/api/plan");
        expect(response.status).toBe(200);
        const body = JSON.parse(response.body) as {
          ok: boolean;
          data: {
            levels: Array<{
              legend: {
                objects: unknown[];
                annotations: string[];
                deferredDimensions: string[];
              };
            }>;
          };
        };
        expect(body.ok).toBe(true);
        return body.data.levels[0]?.legend;
      };
      expect(await readLegend()).toEqual({
        objects: [],
        annotations: [],
        deferredDimensions: [],
      });
      await savePlan(planPath, {
        ...plan,
        revision: plan.revision + 1,
        storeys: plan.storeys.map((storey) => ({
          ...storey,
          annotations: [
            {
              id: "an-live",
              name: "note-live",
              text: "Live legend note",
              at: { x: 20, y: 20 },
            },
          ],
        })),
      });
      expect(await readLegend()).toEqual({
        objects: [],
        annotations: ["Live legend note"],
        deferredDimensions: [],
      });
    } finally {
      await server.close();
    }
  });

  it("serves GET /api/plan with rendered levels and 3D scene data that refresh after an external apply-proposal", async () => {
    const { plan, paths, server } = await setup();
    try {
      const levelId = plan.levels[0]?.id ?? "";
      const readPlanView = async () => {
        const response = await send(server.port, "/api/plan");
        expect(response.status).toBe(200);
        expect(String(response.headers["content-type"])).toContain(
          "application/json",
        );
        expect(String(response.headers["cache-control"])).toContain("no-store");
        return JSON.parse(response.body) as {
          ok: boolean;
          type: string;
          data: {
            planRevision: number;
            levels: Array<{
              id: string;
              name: string;
              order: number;
              svg: string;
            }>;
            entities: Record<string, unknown[]>;
            scene3d: {
              units: string;
              storeys: Array<Record<string, unknown>>;
            };
          };
        };
      };

      const before = await readPlanView();
      expect(before.ok).toBe(true);
      expect(before.type).toBe("plan.view");
      expect(before.data.planRevision).toBe(plan.revision);
      expect(before.data.levels).toHaveLength(1);
      expect(before.data.levels[0]?.id).toBe(levelId);
      expect(before.data.levels[0]?.name).toBe("ground");
      expect(before.data.levels[0]?.svg).toContain('<svg class="plan-svg"');
      expect(before.data.levels[0]?.svg).toContain('viewBox="');
      expect(before.data.entities[levelId]?.length).toBeGreaterThan(0);
      expect(before.data.scene3d.storeys.map((s) => s.levelId)).toEqual([
        levelId,
      ]);

      const created = await createCommentOnDisk(paths, {
        target: {
          kind: "area",
          levelId,
          boundsCm: { x: 100, y: 100, width: 300, height: 200 },
        },
        text: "Enlarge sofa",
      });
      const proposed = await proposeCommentOnDisk(paths, {
        threadId: created.thread.id,
        rawOperations: [
          {
            kind: "object.upsert",
            level: "ground",
            entity: {
              name: "sofa",
              label: "Sofa v2",
              center: { x: 300, y: 180 },
              width: 260,
              depth: 90,
              rotation: 0,
            },
          },
        ],
        expectedRevision: plan.revision,
        message: "Sofa v2",
      });
      const approveBody = JSON.stringify({
        action: "approve",
        threadId: created.thread.id,
        proposalId: proposed.proposal.id,
        baseRevision: plan.revision,
      });
      const approved = await send(server.port, "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: approveBody,
      });
      expect(approved.status).toBe(200);
      const afterApprove = await readPlanView();
      expect(afterApprove.data.planRevision).toBe(plan.revision);

      const applied = await applyProposalOnDisk(paths, {
        threadId: created.thread.id,
        proposalId: proposed.proposal.id,
        expectedRevision: plan.revision,
      });
      expect(applied.planRevision).toBe(plan.revision + 1);

      const commentsState = JSON.parse(
        (await send(server.port, "/api/comments")).body,
      ) as { data: { planRevision: number } };
      expect(commentsState.data.planRevision).toBe(plan.revision + 1);

      const afterApply = await readPlanView();
      expect(afterApply.data.planRevision).toBe(plan.revision + 1);
      expect(afterApply.data.levels[0]?.svg).not.toBe(
        before.data.levels[0]?.svg,
      );
      expect(JSON.stringify(afterApply.data.scene3d)).not.toBe(
        JSON.stringify(before.data.scene3d),
      );
      expect(JSON.stringify(afterApply.data.levels[0]?.svg)).toContain(
        "Sofa v2",
      );
    } finally {
      await server.close();
    }
  });

  it("auto-saves browser threads, replies, resolve/reopen and serializes concurrent writes", async () => {
    const { planPath, plan, paths, server } = await setup();
    const planBefore = await readFile(planPath, "utf8");
    const watcher = new WatcherRegistration(paths, server.port);
    try {
      await watcher.heartbeat(new AbortController().signal);
      const levelId = plan.levels[0]?.id ?? "";
      const createBody = (text: string) =>
        JSON.stringify({
          action: "create",
          target: {
            kind: "area",
            levelId,
            boundsCm: { x: 0, y: 0, width: 600, height: 400 },
          },
          text,
          author: "owner",
        });
      const [first, second] = await Promise.all([
        send(server.port, "/api/comments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: createBody("first"),
        }),
        send(server.port, "/api/comments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: createBody("second"),
        }),
      ]);
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      const parsedFirst = JSON.parse(first.body) as {
        ok: boolean;
        data: {
          thread: { id: string; target: { kind: string; elements: unknown[] } };
          threads: unknown[];
        };
      };
      expect(parsedFirst.ok).toBe(true);
      expect(parsedFirst.data.thread.target.kind).toBe("area");
      expect(parsedFirst.data.thread.target.elements.length).toBeGreaterThan(0);
      expect(parsedFirst.data.threads.length).toBeGreaterThanOrEqual(1);

      const threadId = parsedFirst.data.thread.id;
      const reply = await send(server.port, "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "reply",
          threadId,
          text: "browser reply",
          author: "owner",
        }),
      });
      expect(reply.status).toBe(200);
      const resolved = await send(server.port, "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resolve", threadId, actor: "owner" }),
      });
      expect(resolved.status).toBe(200);
      const sidecar = await loadSidecarFile(paths.sidecarPath);
      const stored = sidecar.threads.find((thread) => thread.id === threadId);
      expect(stored?.status).toBe("resolved");
      expect(stored?.messages.map((message) => message.text)).toEqual([
        "first",
        "browser reply",
      ]);
      expect(sidecar.threads).toHaveLength(2);
      expect(await readFile(planPath, "utf8")).toBe(planBefore);
    } finally {
      watcher.close();
      await server.close();
    }
  });

  it("persists a plan-wide thread and its lifecycle alongside existing spatial notes", async () => {
    const { planPath, plan, paths, server } = await setup();
    const watcher = new WatcherRegistration(paths, server.port);
    try {
      await watcher.heartbeat(new AbortController().signal);
      const levelId = plan.levels[0]?.id ?? "";
      await createCommentOnDisk(paths, {
        target: {
          kind: "area",
          levelId,
          boundsCm: { x: 0, y: 0, width: 50, height: 50 },
        },
        text: "Existing area",
      });
      const room = plan.storeys[0]?.rooms[0];
      if (!room) throw new Error("Missing room in test plan");
      await createCommentOnDisk(paths, {
        target: {
          kind: "element",
          levelId,
          elementKind: "room",
          elementId: room.id,
        },
        text: "Existing room",
      });
      const originalSidecar = await loadSidecarFile(paths.sidecarPath);
      const planBefore = await readFile(planPath, "utf8");
      const post = (body: object) =>
        send(server.port, "/api/comments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const created = await post({
        action: "create",
        text: "Whole plan feedback",
        target: { kind: "plan" },
      });
      expect(created.status).toBe(201);
      const { thread } = JSON.parse(created.body).data;
      expect(thread.target).toEqual({ kind: "plan" });
      expect(
        (
          await post({
            action: "reply",
            threadId: thread.id,
            text: "Following up",
          })
        ).status,
      ).toBe(200);
      expect(
        (await post({ action: "resolve", threadId: thread.id })).status,
      ).toBe(200);
      expect(
        (await post({ action: "reopen", threadId: thread.id })).status,
      ).toBe(200);

      const persisted = await loadSidecarFile(paths.sidecarPath);
      expect(persisted.threads).toHaveLength(3);
      expect(
        persisted.threads.filter((entry) => entry.id !== thread.id),
      ).toEqual(originalSidecar.threads);
      expect(
        persisted.threads.find((entry) => entry.id === thread.id),
      ).toMatchObject({
        target: { kind: "plan" },
        status: "open",
        messages: [{ text: "Whole plan feedback" }, { text: "Following up" }],
      });
      expect(persisted.events.map((event) => event.type)).toEqual([
        "thread.created",
        "thread.created",
        "thread.created",
        "thread.replied",
        "thread.resolved",
        "thread.reopened",
      ]);
      const listed = JSON.parse((await send(server.port, "/api/comments")).body)
        .data.threads;
      expect(listed).toContainEqual(
        expect.objectContaining({ id: thread.id, target: { kind: "plan" } }),
      );
      expect(await readFile(planPath, "utf8")).toBe(planBefore);
    } finally {
      watcher.close();
      await server.close();
    }
  });

  it("rejects non-loopback Host and cross-origin Origin with 403", async () => {
    const { server } = await setup();
    try {
      const badHost = await send(server.port, "/", {
        headers: { host: "evil.example" },
      });
      expect(badHost.status).toBe(403);
      const badOrigin = await send(server.port, "/api/comments", {
        headers: { origin: "http://evil.example" },
      });
      expect(badOrigin.status).toBe(403);
      const differentLoopbackPort = await send(server.port, "/api/comments", {
        headers: { origin: "http://127.0.0.1:1" },
      });
      expect(differentLoopbackPort.status).toBe(403);
      const sameOrigin = await send(server.port, "/api/comments", {
        headers: { origin: `http://127.0.0.1:${server.port}` },
      });
      expect(sameOrigin.status).toBe(200);
    } finally {
      await server.close();
    }
  });

  it("returns HTTP 409 when browser Approve sees a stale plan revision", async () => {
    const { planPath, plan, paths, server } = await setup();
    try {
      const levelId = plan.levels[0]?.id ?? "";
      const created = await createCommentOnDisk(paths, {
        target: {
          kind: "area",
          levelId,
          boundsCm: { x: 100, y: 100, width: 300, height: 200 },
        },
        text: "Resize the sofa",
      });
      const proposed = await proposeCommentOnDisk(paths, {
        threadId: created.thread.id,
        rawOperations: [
          {
            kind: "object.upsert",
            level: "ground",
            entity: {
              name: "sofa",
              label: "Sofa v2",
              center: { x: 300, y: 180 },
              width: 220,
              depth: 90,
              rotation: 0,
            },
          },
        ],
        expectedRevision: plan.revision,
        message: "Sofa v2",
      });
      await savePlan(planPath, { ...plan, revision: plan.revision + 1 });
      const stale = await send(server.port, "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          threadId: created.thread.id,
          proposalId: proposed.proposal.id,
          baseRevision: plan.revision,
        }),
      });
      expect(stale.status).toBe(409);
      expect(JSON.parse(stale.body)).toMatchObject({
        ok: false,
        error: { type: "revision_conflict" },
      });
      const stillPending = await loadSidecarFile(paths.sidecarPath);
      const proposal = stillPending.threads[0]?.proposals.find(
        (candidate) => candidate.id === proposed.proposal.id,
      );
      expect(proposal?.status).toBe("pending");

      await savePlan(planPath, plan);
      const approved = await send(server.port, "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          threadId: created.thread.id,
          proposalId: proposed.proposal.id,
          baseRevision: plan.revision,
        }),
      });
      expect(approved.status).toBe(200);
      expect(JSON.parse(approved.body)).toMatchObject({
        ok: true,
        data: { proposal: { status: "approved" } },
      });
    } finally {
      await server.close();
    }
  });

  it("rejects unknown authors and malformed targets with 400 instead of coercing", async () => {
    const { plan, server } = await setup();
    try {
      const levelId = plan.levels[0]?.id ?? "";
      const badAuthor = await send(server.port, "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          target: {
            kind: "area",
            levelId,
            boundsCm: { x: 0, y: 0, width: 100, height: 100 },
          },
          text: "should fail",
          author: "intruder",
        }),
      });
      expect(badAuthor.status).toBe(400);
      expect(JSON.parse(badAuthor.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
      const badTarget = await send(server.port, "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          target: { kind: "element", levelId, elementKind: "nope" },
          text: "should fail",
          author: "owner",
        }),
      });
      expect(badTarget.status).toBe(400);
      expect(JSON.parse(badTarget.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
    } finally {
      await server.close();
    }
  });

  it("serves only allowlisted PNG assets inside the comments assets directory", async () => {
    const { paths, server } = await setup();
    try {
      const traversal = await send(
        server.port,
        "/api/assets/..%2F..%2Fplan.houseplan.json",
      );
      expect(traversal.status).toBe(400);
      const missing = await send(server.port, "/api/assets/missing.png");
      expect(missing.status).toBe(404);
      const bytes = Buffer.from("89504e470d0a1a0a0000000d", "hex");
      await writeCommentAsset(paths, "context-demo.png", bytes);
      const served = await send(server.port, "/api/assets/context-demo.png");
      expect(served.status).toBe(200);
      expect(String(served.headers["content-type"])).toBe("image/png");
      expect(served.raw.subarray(0, 8).toString("hex")).toBe(
        "89504e470d0a1a0a",
      );
    } finally {
      await server.close();
    }
  });

  it("commits owner decisions offline and exposes watcher presence and delivered cursor in state", async () => {
    const { plan, paths, server } = await setup();
    try {
      const levelId = plan.levels[0]?.id ?? "";
      const post = (body: object) =>
        send(server.port, "/api/comments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const proposalOps = [
        {
          kind: "object.upsert",
          level: "ground",
          entity: {
            name: "sofa",
            label: "Sofa v2",
            center: { x: 300, y: 180 },
            width: 220,
            depth: 90,
            rotation: 0,
          },
        },
      ];
      const created = await createCommentOnDisk(paths, {
        target: {
          kind: "area",
          levelId,
          boundsCm: { x: 100, y: 100, width: 300, height: 200 },
        },
        text: "Move sofa",
      });
      const proposed = await proposeCommentOnDisk(paths, {
        threadId: created.thread.id,
        rawOperations: proposalOps,
        expectedRevision: plan.revision,
        message: "Sofa v2",
      });
      const stateBefore = JSON.parse(
        (await send(server.port, "/api/comments")).body,
      ) as {
        data: {
          watcherConnected: boolean;
          watcherDeliveredSeq: number | null;
          eventSeq: number;
        };
      };
      expect(stateBefore.data.watcherConnected).toBe(false);
      expect(stateBefore.data.watcherDeliveredSeq).toBeNull();
      expect(stateBefore.data.eventSeq).toBe(2);

      const approved = await post({
        action: "approve",
        threadId: created.thread.id,
        proposalId: proposed.proposal.id,
        baseRevision: plan.revision,
      });
      expect(approved.status).toBe(200);
      const approvedBody = JSON.parse(approved.body) as {
        data: {
          proposal: { status: string };
          idempotent: boolean;
          eventSeq: number;
          planRevision: number;
          watcherConnected: boolean;
          watcherDeliveredSeq: number | null;
        };
      };
      expect(approvedBody.data.proposal.status).toBe("approved");
      expect(approvedBody.data.idempotent).toBe(false);
      expect(approvedBody.data.eventSeq).toBe(3);
      expect(approvedBody.data.planRevision).toBe(plan.revision);
      expect(approvedBody.data.watcherConnected).toBe(false);
      expect(approvedBody.data.watcherDeliveredSeq).toBeNull();

      const replayed = await post({
        action: "approve",
        threadId: created.thread.id,
        proposalId: proposed.proposal.id,
        baseRevision: plan.revision,
      });
      expect(replayed.status).toBe(200);
      const replayedBody = JSON.parse(replayed.body) as {
        data: {
          proposal: { status: string };
          idempotent: boolean;
          eventSeq: number;
        };
      };
      expect(replayedBody.data.proposal.status).toBe("approved");
      expect(replayedBody.data.idempotent).toBe(true);
      expect(replayedBody.data.eventSeq).toBe(3);
      const afterReplay = await loadSidecarFile(paths.sidecarPath);
      expect(afterReplay.events.map((event) => event.seq)).toEqual([1, 2, 3]);
      expect(afterReplay.threads[0]?.proposals[0]?.status).toBe("approved");

      const secondThread = await createCommentOnDisk(paths, {
        target: { kind: "plan" },
        text: "Second decision",
      });
      const secondProposal = await proposeCommentOnDisk(paths, {
        threadId: secondThread.thread.id,
        rawOperations: proposalOps,
        expectedRevision: plan.revision,
        message: "Sofa v3",
      });
      const rejected = await post({
        action: "reject",
        threadId: secondThread.thread.id,
        proposalId: secondProposal.proposal.id,
        baseRevision: plan.revision,
      });
      expect(rejected.status).toBe(200);
      const rejectedBody = JSON.parse(rejected.body) as {
        data: {
          proposal: { status: string };
          idempotent: boolean;
          watcherConnected: boolean;
          watcherDeliveredSeq: number | null;
        };
      };
      expect(rejectedBody.data.proposal.status).toBe("rejected");
      expect(rejectedBody.data.idempotent).toBe(false);
      expect(rejectedBody.data.watcherConnected).toBe(false);
      expect(rejectedBody.data.watcherDeliveredSeq).toBeNull();
      const replayedReject = await post({
        action: "reject",
        threadId: secondThread.thread.id,
        proposalId: secondProposal.proposal.id,
        baseRevision: plan.revision,
      });
      const replayedRejectBody = JSON.parse(replayedReject.body) as {
        data: { idempotent: boolean };
      };
      expect(replayedRejectBody.data.idempotent).toBe(true);
      const persisted = await loadSidecarFile(paths.sidecarPath);
      expect(
        persisted.threads
          .find((thread) => thread.id === secondThread.thread.id)
          ?.proposals.find(
            (proposal) => proposal.id === secondProposal.proposal.id,
          )?.status,
      ).toBe("rejected");
      expect(
        persisted.events.filter((event) => event.type === "proposal.rejected"),
      ).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("records the watcher delivered cursor per scope and rejects mismatched scopes", async () => {
    const { directory, plan, paths, server } = await setup();
    const watcher = new WatcherRegistration(paths, server.port);
    const wrongScope = new WatcherRegistration(
      commentsPathsFor(join(directory, "other.houseplan.json")),
      server.port,
    );
    try {
      const levelId = plan.levels[0]?.id ?? "";
      const created = await createCommentOnDisk(paths, {
        target: {
          kind: "area",
          levelId,
          boundsCm: { x: 100, y: 100, width: 300, height: 200 },
        },
        text: "Decide me",
      });
      const proposed = await proposeCommentOnDisk(paths, {
        threadId: created.thread.id,
        rawOperations: [
          {
            kind: "object.upsert",
            level: "ground",
            entity: {
              name: "sofa",
              label: "Sofa v2",
              center: { x: 300, y: 180 },
              width: 220,
              depth: 90,
              rotation: 0,
            },
          },
        ],
        expectedRevision: plan.revision,
        message: "Sofa v2",
      });
      const approved = await send(server.port, "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          threadId: created.thread.id,
          proposalId: proposed.proposal.id,
          baseRevision: plan.revision,
        }),
      });
      const eventSeq = (
        JSON.parse(approved.body) as { data: { eventSeq: number } }
      ).data.eventSeq;
      expect(eventSeq).toBe(3);
      const signal = new AbortController().signal;
      const state = async () =>
        (
          JSON.parse((await send(server.port, "/api/comments")).body) as {
            data: {
              watcherConnected: boolean;
              watcherDeliveredSeq: number | null;
            };
          }
        ).data;

      await watcher.heartbeat(signal);
      expect(await state()).toMatchObject({
        watcherConnected: true,
        watcherDeliveredSeq: null,
      });
      await watcher.reportDelivered(eventSeq, signal);
      expect(await state()).toMatchObject({
        watcherConnected: true,
        watcherDeliveredSeq: eventSeq,
      });
      await watcher.reportDelivered(1, signal);
      expect((await state()).watcherDeliveredSeq).toBe(eventSeq);

      await expect(
        wrongScope.reportDelivered(eventSeq + 1, signal),
      ).rejects.toMatchObject({ type: "invalid_input" });
      expect((await state()).watcherDeliveredSeq).toBe(eventSeq);
    } finally {
      watcher.close();
      wrongScope.close();
      await server.close();
    }
  });
});

describe("area drawing comments over HTTP", () => {
  const setup = async () => {
    const directory = await makeTempDirectory("house-plan-area-http-");
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const server = await startCommentsServer({
      paths,
      versions: versionsServicePort,
      port: 0,
    });
    return { directory, planPath, plan, paths, server };
  };

  it("rasterizes POST /api/comments drawings into note PNGs and serves them as image/png", async () => {
    const { plan, paths, server } = await setup();
    const watcher = new WatcherRegistration(paths, server.port);
    try {
      await watcher.heartbeat(new AbortController().signal);
      const levelId = plan.levels[0]?.id ?? "";
      const boundsCm = { x: 100, y: 100, width: 300, height: 200 };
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
      const created = await send(server.port, "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          target: { kind: "area", levelId, boundsCm },
          text: "Mark this crack",
          author: "owner",
          drawing,
        }),
      });
      expect(created.status, created.body).toBe(201);
      const body = JSON.parse(created.body) as {
        ok: boolean;
        data: {
          thread: {
            id: string;
            messages: Array<{
              text: string;
              attachment?: string;
              drawing?: unknown;
            }>;
          };
          threads: unknown[];
        };
      };
      expect(body.ok).toBe(true);
      const message = body.data.thread.messages[0];
      expect(message?.text).toBe("Mark this crack");
      expect(message?.drawing).toEqual(drawing);
      expect(message?.attachment).toMatch(
        /^note-[A-Za-z0-9_-]+-[A-Za-z0-9_-]+-[a-f0-9]{16}\.png$/u,
      );
      const attachment = message?.attachment ?? "";
      const assetPath = join(paths.assetsDir, attachment);
      expect(existsSync(assetPath)).toBe(true);
      const assetBytes = await readFile(assetPath);
      expect(assetBytes.subarray(0, 8).toString("hex")).toBe(
        "89504e470d0a1a0a",
      );
      expect(assetBytes.readUInt32BE(16)).toBe(1200);
      const served = await send(server.port, `/api/assets/${attachment}`);
      expect(served.status).toBe(200);
      expect(String(served.headers["content-type"])).toBe("image/png");
      expect(served.raw.equals(assetBytes)).toBe(true);
      const sidecar = await loadSidecarFile(paths.sidecarPath);
      expect(sidecar.threads[0]?.messages[0]?.attachment).toBe(attachment);
      expect(sidecar.threads[0]?.messages[0]?.drawing).toEqual(drawing);

      const preview = await send(server.port, "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          target: { kind: "area", levelId, boundsCm },
          text: "Clean area preview",
          author: "owner",
        }),
      });
      expect(preview.status, preview.body).toBe(201);
      const previewBody = JSON.parse(preview.body) as {
        data: {
          thread: { messages: Array<{ attachment?: string }> };
        };
      };
      const previewAttachment =
        previewBody.data.thread.messages[0]?.attachment ?? "";
      expect(previewAttachment).toMatch(/^note-/u);
      expect(existsSync(join(paths.assetsDir, previewAttachment))).toBe(true);
      expect(previewAttachment).not.toBe(attachment);
    } finally {
      watcher.close();
      await server.close();
    }
  });

  it("rejects invalid or oversized drawings with 400 invalid_input without writing assets", async () => {
    const { plan, paths, server } = await setup();
    const watcher = new WatcherRegistration(paths, server.port);
    try {
      await watcher.heartbeat(new AbortController().signal);
      const levelId = plan.levels[0]?.id ?? "";
      const boundsCm = { x: 100, y: 100, width: 300, height: 200 };
      const post = (drawing: unknown, target?: unknown) =>
        send(server.port, "/api/comments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "create",
            target: target ?? { kind: "area", levelId, boundsCm },
            text: "Bad drawing",
            author: "owner",
            drawing,
          }),
        });
      const outOfBounds = await post({
        strokes: [{ points: [{ x: 700, y: 140 }] }],
      });
      expect(outOfBounds.status).toBe(400);
      expect(JSON.parse(outOfBounds.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
      const oversized = await post({
        strokes: Array.from({ length: 101 }, () => ({
          points: [{ x: 150, y: 150 }],
        })),
      });
      expect(oversized.status).toBe(400);
      expect(JSON.parse(oversized.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
      const tooManyPoints = await post({
        strokes: [
          {
            points: Array.from({ length: 2001 }, () => ({ x: 150, y: 150 })),
          },
        ],
      });
      expect(tooManyPoints.status).toBe(400);
      expect(JSON.parse(tooManyPoints.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
      const nonArea = await post(
        { strokes: [{ points: [{ x: 150, y: 150 }] }] },
        { kind: "plan" },
      );
      expect(nonArea.status).toBe(400);
      expect(JSON.parse(nonArea.body)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
      expect(
        existsSync(paths.sidecarPath)
          ? await loadSidecarFile(paths.sidecarPath)
          : { threads: [] },
      ).toMatchObject({ threads: [] });
      expect(existsSync(paths.assetsDir)).toBe(false);
    } finally {
      watcher.close();
      await server.close();
    }
  });
});
