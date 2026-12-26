import { mkdirSync, readdirSync, unlinkSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Either from "effect/Either";
import { afterEach, describe, expect, it } from "vitest";
import { attachMessageAttachment } from "../src/modules/comments/domain.js";
import {
  type AreaDrawingPayload,
  appendReply,
  applyProposalChange,
  applyProposalOnDisk,
  approveCommentOnDisk,
  type CommentSidecar,
  CommentsError,
  type CommentThread,
  changeThreadStatus,
  commentsPathsFor,
  createCommentOnDisk,
  createThread,
  decideProposal,
  decodeCommentSidecar,
  decodeImportedThreads,
  emptySidecar,
  importComments,
  importCommentsOnDisk,
  listComments,
  proposeChanges,
  proposeCommentOnDisk,
  resolveThreads,
} from "../src/modules/comments/index.js";
import { MessageIdSchema } from "../src/modules/comments/schema.js";
import {
  loadSidecarFile,
  removeCommentAsset,
  saveSidecarFile,
  writeCommentAsset,
} from "../src/modules/comments/store.js";
import type { HousePlan } from "../src/modules/plan/index.js";
import { apply } from "../src/modules/plan/index.js";
import {
  fixedClock,
  groundOperations,
  groundPlan,
  planFromOperations,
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
): void => {
  expect(Either.isLeft(result)).toBe(true);
  if (Either.isRight(result)) return;
  expect(result.left.type).toBe(type);
};

const areaThread = (plan: HousePlan, sidecar: CommentSidecar) => {
  const levelId = plan.levels[0]?.id ?? "";
  const context = fixedClock();
  const created = expectOk(
    createThread(
      plan,
      sidecar,
      {
        target: {
          kind: "area",
          levelId,
          boundsCm: { x: 0, y: 0, width: 600, height: 400 },
        },
        text: "Check this zone",
        author: "owner",
      },
      context,
    ),
  );
  return { ...created, context };
};

describe("comments sidecar persistence", () => {
  it("persists atomically through a unique temp file and round-trips the sidecar", async () => {
    const directory = await makeTempDirectory("house-plan-comments-store-");
    const planPath = join(directory, "plan.houseplan.json");
    const paths = commentsPathsFor(planPath);
    expect(paths.sidecarPath).toBe(`${planPath}.comments.json`);
    expect(paths.assetsDir).toBe(`${planPath}.comments-assets`);
    const custom = commentsPathsFor(
      planPath,
      join(directory, "custom.comments.json"),
    );
    expect(custom.assetsDir).toBe(join(directory, "custom.comments-assets"));

    const sidecar: CommentSidecar = {
      ...emptySidecar(3),
      eventSeq: 2,
      events: [
        {
          seq: 1,
          type: "thread.created",
          threadId: threadId("t1"),
          createdAt: "now",
          planRevision: 3,
        },
        {
          seq: 2,
          type: "thread.replied",
          threadId: threadId("t1"),
          createdAt: "now",
          planRevision: 3,
        },
      ],
    };
    await saveSidecarFile(paths.sidecarPath, sidecar);
    const loaded = await loadSidecarFile(paths.sidecarPath);
    expect(loaded).toEqual(sidecar);
    const files = await readdir(directory);
    expect(files.filter((name) => name.endsWith(".tmp"))).toEqual([]);
    const raw = JSON.parse(await readFile(paths.sidecarPath, "utf8")) as {
      schemaVersion: number;
    };
    expect(raw.schemaVersion).toBe(1);
    expect(
      await loadSidecarFile(join(directory, "missing.comments.json")),
    ).toEqual(emptySidecar());
  });

  it("rejects a malformed sidecar instead of silently repairing it", async () => {
    const directory = await makeTempDirectory("house-plan-comments-bad-");
    const path = join(directory, "bad.comments.json");
    await writeFile(path, JSON.stringify({ schemaVersion: 2 }), "utf8");
    await expect(loadSidecarFile(path)).rejects.toThrow();
  });
});

describe("comments targeting and live resolution", () => {
  it("computes deterministic intersecting entities sorted by kind then id", () => {
    const plan = groundPlan();
    const first = areaThread(plan, emptySidecar(plan.revision));
    const second = areaThread(plan, emptySidecar(plan.revision));
    const target = first.thread.target;
    expect(target.kind).toBe("area");
    if (target.kind !== "area") return;
    const kinds = target.elements.map((element) => element.kind);
    expect(kinds).toEqual([...kinds].toSorted());
    expect(new Set(kinds)).toEqual(
      new Set(["object", "opening", "room", "wall"]),
    );
    expect(target.elements.map((element) => element.id).join(",")).toBe(
      second.thread.target.kind === "area"
        ? second.thread.target.elements.map((element) => element.id).join(",")
        : "",
    );
    for (const element of target.elements)
      expect(element.lastSeenName.length).toBeGreaterThan(0);
  });

  it("resolves current names live, retains lastSeenName and flags removed or replaced entities as orphaned", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const room = plan.storeys[0]?.rooms[0];
    const wall = plan.storeys[0]?.walls[0];
    const opening = plan.storeys[0]?.openings[0];
    expect(room && wall && opening).toBeTruthy();
    if (!room || !wall || !opening) return;

    const renamed: HousePlan = {
      ...plan,
      revision: plan.revision + 1,
      storeys: plan.storeys.map((storey) => ({
        ...storey,
        rooms: storey.rooms.map((candidate) =>
          candidate.id === room.id
            ? { ...candidate, name: "Salon" }
            : candidate,
        ),
      })),
    };
    const resolvedRenamed = resolveThreads(renamed, created.sidecar.threads)[0];
    expect(resolvedRenamed?.target.kind).toBe("area");
    if (resolvedRenamed?.target.kind === "area") {
      const resolvedRoom = resolvedRenamed.target.elements.find(
        (element) => element.id === room.id,
      );
      expect(resolvedRoom).toMatchObject({
        lastSeenName: "living",
        currentName: "Salon",
        orphaned: false,
      });
    }

    const removed = apply(renamed, renamed.revision, [
      { kind: "room.remove", level: "ground", name: "Salon" },
    ]);
    expect("ok" in removed).toBe(false);
    if ("ok" in removed) return;
    const replaced = apply(removed, removed.revision, [
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "Salon", type: "living", seed: { x: 300, y: 200 } },
      },
    ]);
    expect("ok" in replaced).toBe(false);
    if ("ok" in replaced) return;
    const resolvedOrphan = resolveThreads(replaced, created.sidecar.threads)[0];
    if (resolvedOrphan?.target.kind === "area") {
      const orphan = resolvedOrphan.target.elements.find(
        (element) => element.id === room.id,
      );
      expect(orphan).toMatchObject({
        lastSeenName: "living",
        currentName: null,
        orphaned: true,
      });
      expect(
        resolvedOrphan.target.currentElements.some(
          (element) =>
            element.kind === "room" &&
            element.id !== room.id &&
            element.name === "Salon",
        ),
      ).toBe(true);
      expect(resolvedOrphan.planRevision).toBe(plan.revision);
    }
  });

  it("marks an element target orphaned when its entity is deleted while preserving the thread", () => {
    const plan = groundPlan();
    const room = plan.storeys[0]?.rooms[0];
    const levelId = plan.levels[0]?.id ?? "";
    expect(room).toBeTruthy();
    if (!room) return;
    const created = expectOk(
      createThread(
        plan,
        emptySidecar(plan.revision),
        {
          target: {
            kind: "element",
            levelId,
            elementKind: "room",
            elementId: room.id,
          },
          text: "Note on room",
        },
        fixedClock(),
      ),
    );
    const removed = apply(plan, plan.revision, [
      { kind: "room.remove", level: "ground", name: room.name },
    ]);
    expect("ok" in removed).toBe(false);
    if ("ok" in removed) return;
    const resolved = resolveThreads(removed, created.sidecar.threads)[0];
    expect(resolved?.target.kind).toBe("element");
    if (resolved?.target.kind === "element")
      expect(resolved.target.element).toMatchObject({
        id: room.id,
        lastSeenName: "living",
        currentName: null,
        orphaned: true,
      });
    expect(resolved?.messages).toHaveLength(1);
  });
});

describe("comments threads, events and import", () => {
  it("appends replies chronologically, bumps updatedAt and keeps a 500-event ring buffer", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    let sidecar = created.sidecar;
    let thread: CommentThread = created.thread;
    let lastEventSeq = sidecar.eventSeq;
    const context = created.context;
    for (let index = 0; index < 505; index += 1) {
      const replied = expectOk(
        appendReply(
          plan,
          sidecar,
          {
            threadId: thread.id,
            author: index % 2 === 0 ? "agent" : "owner",
            text: `reply ${index}`,
          },
          context,
        ),
      );
      sidecar = replied.sidecar;
      thread = replied.thread;
      expect(replied.event.seq).toBe(lastEventSeq + 1);
      lastEventSeq = replied.event.seq;
    }
    expect(sidecar.eventSeq).toBe(506);
    expect(sidecar.events).toHaveLength(500);
    expect(sidecar.events[0]?.seq).toBe(7);
    expect(sidecar.events.at(-1)?.seq).toBe(506);
    expect(thread.messages).toHaveLength(506);
    expect(thread.messages[1]?.text).toBe("reply 0");
    expect(thread.updatedAt >= thread.createdAt).toBe(true);
    for (let index = 1; index < thread.messages.length; index += 1) {
      const current = thread.messages[index];
      const previous = thread.messages[index - 1];
      expect(
        current !== undefined &&
          previous !== undefined &&
          current.createdAt >= previous.createdAt,
      ).toBe(true);
    }
  });

  it("imports exported JSON idempotently without duplicating thread or message IDs", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const exportPayload = {
      schemaVersion: 1,
      threads: [
        {
          ...created.thread,
          messages: [
            ...created.thread.messages,
            {
              id: "msg-extra",
              author: "agent" as const,
              createdAt: "2026-01-02T00:00:00.000Z",
              text: "Imported follow-up",
            },
          ],
          updatedAt: "2026-01-02T00:00:00.000Z",
        },
      ],
    };
    const first = expectOk(
      importComments(
        plan,
        emptySidecar(plan.revision),
        exportPayload,
        fixedClock(),
      ),
    );
    expect(first.summary).toMatchObject({
      threadsAdded: 1,
      messagesAdded: 2,
    });
    const second = expectOk(
      importComments(plan, first.sidecar, exportPayload, fixedClock()),
    );
    expect(second.summary).toMatchObject({
      threadsAdded: 0,
      messagesAdded: 0,
      proposalsAdded: 0,
    });
    expect(second.sidecar.threads).toHaveLength(1);
    expect(
      second.sidecar.threads[0]?.messages.map((message) => message.id),
    ).toEqual([created.thread.messages[0]?.id, "msg-extra"]);
    expect(second.sidecar.eventSeq).toBe(first.sidecar.eventSeq);
  });
});

describe("proposal state machine", () => {
  const sofaOps = [
    {
      kind: "object.upsert",
      level: "ground",
      entity: {
        name: "sofa",
        label: "Bigger sofa",
        center: { x: 300, y: 180 },
        width: 240,
        depth: 90,
        rotation: 0,
      },
    },
  ];

  const proposeSofa = (
    plan: HousePlan,
    sidecar: CommentSidecar,
    context: ReturnType<typeof fixedClock>,
    threadId: string,
    message: string,
  ) =>
    expectOk(
      proposeChanges(
        plan,
        sidecar,
        {
          threadId,
          rawOperations: sofaOps,
          expectedRevision: plan.revision,
          message,
        },
        context,
      ),
    );

  it("rejects invalid operations, unsupported opening variants and stale revisions before creating proposals", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const context = created.context;
    const threadId = created.thread.id;

    expectFailure(
      proposeChanges(
        plan,
        created.sidecar,
        {
          threadId,
          rawOperations: [{ kind: "nope" }],
          expectedRevision: plan.revision,
          message: "bad",
        },
        context,
      ),
      "invalid_input",
    );
    expectFailure(
      proposeChanges(
        plan,
        created.sidecar,
        {
          threadId,
          rawOperations: [
            {
              kind: "opening.upsert",
              level: "ground",
              entity: {
                name: "entry",
                wall: "floor-south",
                type: "door",
                variant: "not-a-variant",
                offset: 150,
                width: 90,
              },
            },
          ],
          expectedRevision: plan.revision,
          message: "bad variant",
        },
        context,
      ),
      "invalid_input",
    );
    expectFailure(
      proposeChanges(
        plan,
        created.sidecar,
        {
          threadId,
          rawOperations: sofaOps,
          expectedRevision: plan.revision + 1,
          message: "stale",
        },
        context,
      ),
      "revision_conflict",
    );
  });

  it("supersedes pending proposals when a newer proposal is created", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const context = created.context;
    const threadId = created.thread.id;

    const firstProposal = expectOk(
      proposeChanges(
        plan,
        created.sidecar,
        {
          threadId,
          rawOperations: sofaOps,
          expectedRevision: plan.revision,
          message: "Bigger sofa",
        },
        context,
      ),
    );
    expect(firstProposal.proposal.status).toBe("pending");
    expect(firstProposal.afterPlan.revision).toBe(plan.revision + 1);
    expect(firstProposal.thread.status).toBe("waiting_approval");
    expect(plan.revision).toBe(1);

    const secondProposal = expectOk(
      proposeChanges(
        plan,
        firstProposal.sidecar,
        {
          threadId,
          rawOperations: sofaOps,
          expectedRevision: plan.revision,
          message: "Newer sofa",
        },
        context,
      ),
    );
    expect(
      secondProposal.thread.proposals.map((proposal) => proposal.status),
    ).toEqual(["superseded", "pending"]);
  });

  it("blocks apply-proposal until approval and rejects duplicate approve of superseded proposals", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const context = created.context;
    const threadId = created.thread.id;
    const firstProposal = proposeSofa(
      plan,
      created.sidecar,
      context,
      threadId,
      "First",
    );
    const secondProposal = proposeSofa(
      plan,
      firstProposal.sidecar,
      context,
      threadId,
      "Second",
    );

    expectFailure(
      applyProposalChange(
        plan,
        secondProposal.sidecar,
        {
          threadId,
          proposalId: secondProposal.proposal.id,
          expectedRevision: plan.revision,
        },
        context,
      ),
      "invalid_input",
    );
    const approved = expectOk(
      decideProposal(
        plan,
        secondProposal.sidecar,
        {
          threadId,
          proposalId: secondProposal.proposal.id,
          decision: "approve",
        },
        context,
      ),
    );
    expect(approved.idempotent).toBe(false);
    expect(approved.proposal.status).toBe("approved");
    const duplicateApprove = expectOk(
      decideProposal(
        plan,
        approved.sidecar,
        {
          threadId,
          proposalId: secondProposal.proposal.id,
          decision: "approve",
        },
        context,
      ),
    );
    expect(duplicateApprove.idempotent).toBe(true);
    expectFailure(
      decideProposal(
        plan,
        approved.sidecar,
        {
          threadId,
          proposalId: firstProposal.proposal.id,
          decision: "approve",
        },
        context,
      ),
      "invalid_input",
    );
    expectFailure(
      applyProposalChange(
        plan,
        approved.sidecar,
        {
          threadId,
          proposalId: secondProposal.proposal.id,
          expectedRevision: plan.revision + 1,
        },
        context,
      ),
      "revision_conflict",
    );
  });

  it("applies an approved proposal to the plan, marks it applied and opens the thread", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const context = created.context;
    const proposed = proposeSofa(
      plan,
      created.sidecar,
      context,
      created.thread.id,
      "Bigger sofa",
    );
    const approved = expectOk(
      decideProposal(
        plan,
        proposed.sidecar,
        {
          threadId: created.thread.id,
          proposalId: proposed.proposal.id,
          decision: "approve",
        },
        context,
      ),
    );

    const applied = expectOk(
      applyProposalChange(
        plan,
        approved.sidecar,
        {
          threadId: created.thread.id,
          proposalId: proposed.proposal.id,
          expectedRevision: plan.revision,
        },
        context,
      ),
    );
    expect(applied.plan.revision).toBe(plan.revision + 1);
    expect(applied.proposal.status).toBe("applied");
    expect(applied.proposal.appliedRevision).toBe(applied.plan.revision);
    expect(applied.thread.status).toBe("open");
    const updatedSofa = applied.plan.storeys[0]?.objects.find(
      (object) => object.name === "sofa",
    );
    expect(updatedSofa?.label).toBe("Bigger sofa");
  });

  it("rejects a pending proposal, keeps reject idempotent and returns the thread to open", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const context = created.context;
    const proposed = proposeSofa(
      plan,
      created.sidecar,
      context,
      created.thread.id,
      "Reject me",
    );
    const rejected = expectOk(
      decideProposal(
        plan,
        proposed.sidecar,
        {
          threadId: created.thread.id,
          proposalId: proposed.proposal.id,
          decision: "reject",
        },
        context,
      ),
    );
    expect(rejected.proposal.status).toBe("rejected");
    expect(rejected.thread.status).toBe("open");
    expect(
      expectOk(
        decideProposal(
          plan,
          rejected.sidecar,
          {
            threadId: created.thread.id,
            proposalId: proposed.proposal.id,
            decision: "reject",
          },
          context,
        ),
      ).idempotent,
    ).toBe(true);
  });

  it("rejects decisions on applied proposals and blocks proposals on resolved threads until reopened", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const context = created.context;
    const threadId = created.thread.id;
    const proposed = proposeSofa(
      plan,
      created.sidecar,
      context,
      created.thread.id,
      "Apply me",
    );
    const approved = expectOk(
      decideProposal(
        plan,
        proposed.sidecar,
        {
          threadId,
          proposalId: proposed.proposal.id,
          decision: "approve",
        },
        context,
      ),
    );
    const applied = expectOk(
      applyProposalChange(
        plan,
        approved.sidecar,
        {
          threadId,
          proposalId: proposed.proposal.id,
          expectedRevision: plan.revision,
        },
        context,
      ),
    );
    expectFailure(
      decideProposal(
        applied.plan,
        applied.sidecar,
        {
          threadId,
          proposalId: proposed.proposal.id,
          decision: "reject",
        },
        context,
      ),
      "invalid_input",
    );

    const resolved = expectOk(
      changeThreadStatus(
        applied.plan,
        applied.sidecar,
        { threadId, action: "resolve" },
        context,
      ),
    );
    expectFailure(
      proposeChanges(
        applied.plan,
        resolved.sidecar,
        {
          threadId,
          rawOperations: sofaOps,
          expectedRevision: applied.plan.revision,
          message: "blocked",
        },
        context,
      ),
      "invalid_input",
    );
    const reopened = expectOk(
      changeThreadStatus(
        applied.plan,
        resolved.sidecar,
        { threadId, action: "reopen" },
        context,
      ),
    );
    expect(reopened.thread.status).toBe("open");
  });

  it("normalizes imported approvals to pending and merges status updates on existing threads", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const context = created.context;
    const proposed = expectOk(
      proposeChanges(
        plan,
        created.sidecar,
        {
          threadId: created.thread.id,
          rawOperations: [
            {
              kind: "object.upsert",
              level: "ground",
              entity: {
                name: "sofa",
                label: "Sofa export",
                center: { x: 300, y: 180 },
                width: 220,
                depth: 90,
                rotation: 0,
              },
            },
          ],
          expectedRevision: plan.revision,
          message: "Export me",
        },
        context,
      ),
    );
    const approvedThread = {
      ...proposed.thread,
      status: "waiting_approval" as const,
      updatedAt: "2026-02-01T00:00:00.000Z",
      proposals: proposed.thread.proposals.map((proposal) => ({
        ...proposal,
        status: "approved" as const,
        updatedAt: "2026-02-01T00:00:00.000Z",
      })),
    };
    const importedFresh = expectOk(
      importComments(
        plan,
        emptySidecar(plan.revision),
        { schemaVersion: 1, threads: [approvedThread] },
        context,
      ),
    );
    const freshProposal = importedFresh.sidecar.threads[0]?.proposals[0];
    expect(freshProposal?.status).toBe("pending");
    expect(freshProposal?.appliedRevision).toBeUndefined();
    expect(importedFresh.sidecar.threads[0]?.status).toBe("waiting_approval");
    expect(
      importedFresh.events.some((event) => event.type === "proposal.approved"),
    ).toBe(false);

    const rejectedThread = {
      ...proposed.thread,
      status: "open" as const,
      updatedAt: "2026-03-01T00:00:00.000Z",
      proposals: proposed.thread.proposals.map((proposal) => ({
        ...proposal,
        status: "rejected" as const,
        updatedAt: "2026-03-01T00:00:00.000Z",
      })),
    };
    const importedExisting = expectOk(
      importComments(
        plan,
        proposed.sidecar,
        { schemaVersion: 1, threads: [rejectedThread] },
        context,
      ),
    );
    expect(importedExisting.sidecar.threads[0]?.proposals[0]?.status).toBe(
      "rejected",
    );
    expect(importedExisting.sidecar.threads[0]?.status).toBe("open");
    expect(
      importedExisting.events.some(
        (event) => event.type === "proposal.rejected",
      ),
    ).toBe(true);

    const resolvedThread = {
      ...proposed.thread,
      status: "resolved" as const,
      updatedAt: "2026-04-01T00:00:00.000Z",
    };
    const importedResolved = expectOk(
      importComments(
        plan,
        proposed.sidecar,
        { schemaVersion: 1, threads: [resolvedThread] },
        context,
      ),
    );
    expect(importedResolved.sidecar.threads[0]?.status).toBe("resolved");
  });

  it("preserves an offline approval only when the imported proposal matches the reviewed content", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const context = created.context;
    const proposed = expectOk(
      proposeChanges(
        plan,
        created.sidecar,
        {
          threadId: created.thread.id,
          rawOperations: [
            {
              kind: "object.upsert",
              level: "ground",
              entity: {
                name: "sofa",
                label: "Offline sofa",
                center: { x: 300, y: 180 },
                width: 220,
                depth: 90,
                rotation: 0,
              },
            },
          ],
          expectedRevision: plan.revision,
          message: "Offline proposal",
        },
        context,
      ),
    );
    const offlineApproved = {
      ...proposed.thread,
      status: "waiting_approval" as const,
      updatedAt: "2099-01-01T00:00:00.000Z",
      proposals: proposed.thread.proposals.map((proposal) => ({
        ...proposal,
        status: "approved" as const,
        updatedAt: "2099-01-01T00:00:00.000Z",
      })),
    };
    const imported = expectOk(
      importComments(
        plan,
        proposed.sidecar,
        { schemaVersion: 1, threads: [offlineApproved] },
        context,
      ),
    );
    expect(imported.sidecar.threads[0]?.proposals[0]?.status).toBe("approved");
    expect(
      imported.events.some((event) => event.type === "proposal.approved"),
    ).toBe(true);
    const applied = expectOk(
      applyProposalChange(
        plan,
        imported.sidecar,
        {
          threadId: created.thread.id,
          proposalId: proposed.proposal.id,
          expectedRevision: plan.revision,
        },
        context,
      ),
    );
    expect(applied.proposal.status).toBe("applied");
    expect(
      applied.plan.storeys[0]?.objects.find((object) => object.name === "sofa")
        ?.label,
    ).toBe("Offline sofa");
  });

  it("ignores imported changes to an approved proposal's operations or status", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const context = created.context;
    const proposed = expectOk(
      proposeChanges(
        plan,
        created.sidecar,
        {
          threadId: created.thread.id,
          rawOperations: [
            {
              kind: "object.upsert",
              level: "ground",
              entity: {
                name: "sofa",
                label: "Reviewed sofa",
                center: { x: 300, y: 180 },
                width: 220,
                depth: 90,
                rotation: 0,
              },
            },
          ],
          expectedRevision: plan.revision,
          message: "Reviewed proposal",
        },
        context,
      ),
    );
    const approved = expectOk(
      decideProposal(
        plan,
        proposed.sidecar,
        {
          threadId: created.thread.id,
          proposalId: proposed.proposal.id,
          decision: "approve",
        },
        context,
      ),
    );
    const tampered = {
      ...approved.thread,
      status: "waiting_approval" as const,
      updatedAt: "2099-01-01T00:00:00.000Z",
      proposals: approved.thread.proposals.map((proposal) => ({
        ...proposal,
        status: "pending" as const,
        updatedAt: "2099-01-01T00:00:00.000Z",
        operations: [
          {
            kind: "object.upsert" as const,
            level: "ground",
            entity: {
              name: "sofa",
              label: "Tampered sofa",
              center: { x: 300, y: 180 },
              width: 220,
              depth: 90,
              rotation: 0,
            },
          },
        ],
      })),
    };
    const imported = expectOk(
      importComments(
        plan,
        approved.sidecar,
        { schemaVersion: 1, threads: [tampered] },
        context,
      ),
    );
    const importedProposal = imported.sidecar.threads[0]?.proposals[0];
    expect(importedProposal?.status).toBe("approved");
    expect(importedProposal?.message).toBe("Reviewed proposal");
    expect(importedProposal?.operations[0]).toMatchObject({
      entity: { label: "Reviewed sofa" },
    });
    const applied = expectOk(
      applyProposalChange(
        plan,
        imported.sidecar,
        {
          threadId: created.thread.id,
          proposalId: proposed.proposal.id,
          expectedRevision: plan.revision,
        },
        context,
      ),
    );
    expect(
      applied.plan.storeys[0]?.objects.find((object) => object.name === "sofa")
        ?.label,
    ).toBe("Reviewed sofa");
  });

  it("rejects an approved proposal with an unsupported opening variant before mutating the plan", () => {
    const plan = groundPlan();
    const created = areaThread(plan, emptySidecar(plan.revision));
    const now = "2026-01-01T00:00:00.000Z";
    const badProposal = {
      id: proposalId("proposal-bad"),
      status: "approved" as const,
      createdAt: now,
      updatedAt: now,
      baseRevision: plan.revision,
      message: "Bad variant",
      operations: [
        {
          kind: "opening.upsert" as const,
          level: "ground",
          entity: {
            name: "entry",
            wall: "floor-south",
            type: "door" as const,
            variant: "unsupported",
            offset: 150,
            width: 90,
            hinge: "left" as const,
            swing: "in" as const,
          },
        },
      ],
      previewPaths: [],
    };
    const sidecar: CommentSidecar = {
      ...created.sidecar,
      threads: [
        {
          ...created.thread,
          status: "waiting_approval",
          proposals: [badProposal],
        },
      ],
    };
    const applied = applyProposalChange(
      plan,
      sidecar,
      {
        threadId: created.thread.id,
        proposalId: "proposal-bad",
        expectedRevision: plan.revision,
      },
      created.context,
    );
    expectFailure(applied, "invalid_input");
  });

  it("applies an approved proposal through the CLI service and increments the plan revision", async () => {
    const directory = await makeTempDirectory("house-plan-comments-apply-");
    const planPath = join(directory, "plan.houseplan.json");
    const plan = planFromOperations(groundOperations());
    const { savePlan } = await import("../src/modules/filesystem/plan-file.js");
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const listed = await listComments(paths);
    const levelId = listed.plan.levels[0]?.id ?? "";
    const thread = expectOk(
      createThread(
        listed.plan,
        listed.sidecar,
        {
          target: {
            kind: "area",
            levelId,
            boundsCm: { x: 100, y: 100, width: 300, height: 200 },
          },
          text: "Apply this",
        },
        fixedClock(),
      ),
    );
    await saveSidecarFile(paths.sidecarPath, thread.sidecar);
    const proposed = await proposeCommentOnDisk(paths, {
      threadId: thread.thread.id,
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
      expectedRevision: listed.plan.revision,
      message: "Rename sofa",
    });
    expect(proposed.previewPaths.length).toBe(2);
    const afterPropose = JSON.parse(await readFile(planPath, "utf8")) as {
      revision: number;
    };
    expect(afterPropose.revision).toBe(listed.plan.revision);
    await approveCommentOnDisk(paths, {
      threadId: thread.thread.id,
      proposalId: proposed.proposal.id,
      actor: "owner",
    });
    const applied = await applyProposalOnDisk(paths, {
      threadId: thread.thread.id,
      proposalId: proposed.proposal.id,
      expectedRevision: listed.plan.revision,
    });
    expect(applied.planRevision).toBe(listed.plan.revision + 1);
    expect(applied.proposal.status).toBe("applied");
    const onDisk = JSON.parse(await readFile(planPath, "utf8")) as {
      revision: number;
    };
    expect(onDisk.revision).toBe(listed.plan.revision + 1);
  });

  it("retains the approved sidecar with recovery guidance when the sidecar write fails after the plan write", async () => {
    const directory = await makeTempDirectory(
      "house-plan-comments-apply-recovery-",
    );
    const sidecarDir = join(directory, "sidecar-store");
    await mkdir(sidecarDir);
    const planPath = join(directory, "plan.houseplan.json");
    const sidecarPath = join(sidecarDir, "comments.json");
    const plan = planFromOperations(groundOperations());
    const { savePlan } = await import("../src/modules/filesystem/plan-file.js");
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath, sidecarPath);
    const listed = await listComments(paths);
    const levelId = listed.plan.levels[0]?.id ?? "";
    const thread = expectOk(
      createThread(
        listed.plan,
        listed.sidecar,
        {
          target: {
            kind: "area",
            levelId,
            boundsCm: { x: 100, y: 100, width: 300, height: 200 },
          },
          text: "Apply this",
        },
        fixedClock(),
      ),
    );
    await saveSidecarFile(paths.sidecarPath, thread.sidecar);
    const proposed = await proposeCommentOnDisk(paths, {
      threadId: thread.thread.id,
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
      expectedRevision: listed.plan.revision,
      message: "Rename sofa",
    });
    await approveCommentOnDisk(paths, {
      threadId: thread.thread.id,
      proposalId: proposed.proposal.id,
      actor: "owner",
    });

    await chmod(sidecarDir, 0o555);
    let failure: unknown;
    try {
      await applyProposalOnDisk(paths, {
        threadId: thread.thread.id,
        proposalId: proposed.proposal.id,
        expectedRevision: listed.plan.revision,
      });
    } catch (cause) {
      failure = cause;
    } finally {
      await chmod(sidecarDir, 0o755);
    }

    if (!(failure instanceof CommentsError)) {
      expect(failure).toBeInstanceOf(CommentsError);
      return;
    }
    expect(failure.type).toBe("internal");
    expect(failure.message).toContain(
      `Plan was updated to revision ${listed.plan.revision + 1}`,
    );
    expect(failure.hint).toContain("Recovery:");
    expect(failure.cause).toBeDefined();

    const onDiskPlan = JSON.parse(await readFile(planPath, "utf8")) as {
      revision: number;
    };
    expect(onDiskPlan.revision).toBe(listed.plan.revision + 1);
    const persisted = await loadSidecarFile(paths.sidecarPath);
    const proposal = persisted.threads[0]?.proposals.find(
      (candidate) => candidate.id === proposed.proposal.id,
    );
    expect(proposal?.status).toBe("approved");
    expect(proposal?.appliedRevision).toBeUndefined();
  });
});

describe("area note drawing and attachment schema", () => {
  const levelIdFor = (plan: HousePlan): string => plan.levels[0]?.id ?? "";
  const areaTarget = (plan: HousePlan) => ({
    kind: "area" as const,
    levelId: levelIdFor(plan),
    boundsCm: { x: 100, y: 100, width: 300, height: 200 },
  });
  const validDrawing = {
    strokes: [
      {
        points: [
          { x: 120, y: 140 },
          { x: 180, y: 160 },
          { x: 240, y: 180 },
        ],
      },
    ],
  };

  it("stores validated finite cm drawing strokes and attaches allowlisted attachments through the attach path", () => {
    const plan = groundPlan();
    const created = expectOk(
      createThread(
        plan,
        emptySidecar(plan.revision),
        {
          target: areaTarget(plan),
          text: "Mark the wall crack",
          author: "owner",
          drawing: validDrawing,
        },
        fixedClock(),
      ),
    );
    expect(created.message.drawing).toEqual(validDrawing);
    expect(created.message.attachment).toBeUndefined();
    const attached = expectOk(
      attachMessageAttachment(
        created.sidecar,
        created.thread.id,
        created.message.id,
        "note-thread-1-12345678.png",
      ),
    );
    const decoded = decodeCommentSidecar(attached);
    expect(Either.isRight(decoded)).toBe(true);
    if (Either.isRight(decoded)) {
      const message = decoded.right.threads[0]?.messages[0];
      expect(message?.drawing).toEqual(validDrawing);
      expect(message?.attachment).toBe("note-thread-1-12345678.png");
    }
  });

  it("rejects out-of-bounds points, non-finite coordinates, oversized drawings and unsafe attachment names", () => {
    const plan = groundPlan();
    const sidecar = emptySidecar(plan.revision);
    const attempt = (
      input: Readonly<{
        drawing?: AreaDrawingPayload;
        target?: ReturnType<typeof areaTarget> | { kind: "plan" };
      }>,
    ) =>
      createThread(
        plan,
        sidecar,
        {
          target: input.target ?? areaTarget(plan),
          text: "Check",
          author: "owner",
          ...(input.drawing !== undefined ? { drawing: input.drawing } : {}),
        },
        fixedClock(),
      );

    expectFailure(
      attempt({
        drawing: {
          strokes: [
            {
              points: [
                { x: 100, y: 100 },
                { x: 400.1, y: 120 },
              ],
            },
          ],
        },
      }),
      "invalid_input",
    );
    expectFailure(
      attempt({
        drawing: {
          strokes: [{ points: [{ x: Number.NaN, y: 120 }] }],
        },
      }),
      "invalid_input",
    );
    expectFailure(
      attempt({
        drawing: {
          strokes: [{ points: [{ x: 120, y: 120 }] }, { points: [] }],
        },
      }),
      "invalid_input",
    );
    const tooManyStrokes = {
      strokes: Array.from({ length: 101 }, () => ({
        points: [{ x: 150, y: 150 }],
      })),
    };
    expectFailure(attempt({ drawing: tooManyStrokes }), "invalid_input");
    const tooManyPoints = {
      strokes: [
        {
          points: Array.from({ length: 2001 }, (_, index) => ({
            x: 110 + (index % 100) * 0.1,
            y: 110,
          })),
        },
      ],
    };
    expectFailure(attempt({ drawing: tooManyPoints }), "invalid_input");
    const splitPoints = Array.from({ length: 1001 }, () => ({
      x: 150,
      y: 150,
    }));
    expectFailure(
      attempt({
        drawing: {
          strokes: [{ points: splitPoints }, { points: splitPoints }],
        },
      }),
      "invalid_input",
    );
    const created = expectOk(
      createThread(
        plan,
        sidecar,
        {
          target: areaTarget(plan),
          text: "Check attachment",
          author: "owner",
        },
        fixedClock(),
      ),
    );
    expectFailure(
      attachMessageAttachment(
        created.sidecar,
        created.thread.id,
        created.message.id,
        "../plan.png",
      ),
      "invalid_input",
    );
    expectFailure(
      attachMessageAttachment(
        created.sidecar,
        created.thread.id,
        created.message.id,
        "note-1.PNG-script.svg",
      ),
      "invalid_input",
    );
    expectFailure(
      attempt({ target: { kind: "plan" }, drawing: validDrawing }),
      "invalid_input",
    );
  });

  it("rejects message attachments on non-area notes", () => {
    const plan = groundPlan();
    const created = expectOk(
      createThread(
        plan,
        emptySidecar(plan.revision),
        {
          target: { kind: "plan" },
          text: "Plan-wide note",
          author: "owner",
        },
        fixedClock(),
      ),
    );
    expectFailure(
      attachMessageAttachment(
        created.sidecar,
        created.thread.id,
        created.message.id,
        "note-thread-1-12345678.png",
      ),
      "invalid_input",
    );
  });

  it("rasterizes a narrow area selection without exceeding the raster height guard", async () => {
    const directory = await makeTempDirectory("house-plan-comments-narrow-");
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    const { savePlan } = await import("../src/modules/filesystem/plan-file.js");
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const levelId = plan.levels[0]?.id ?? "";
    const created = await createCommentOnDisk(
      paths,
      {
        target: {
          kind: "area",
          levelId,
          boundsCm: { x: 100, y: 0, width: 20, height: 400 },
        },
        text: "Narrow wall selection",
        author: "owner",
      },
      fixedClock(),
    );
    const attachment = created.thread.messages[0]?.attachment ?? "";
    expect(attachment).toMatch(/^note-.*-[a-f0-9]{16}\.png$/u);
    const bytes = await readFile(join(paths.assetsDir, attachment));
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBeGreaterThan(0);
    expect(bytes.readUInt32BE(20)).toBeLessThanOrEqual(16384);
  });

  it.each([
    { x: 0, y: 0, width: 600, height: 0.1 },
    { x: 0, y: 0, width: 1000, height: 0.1 },
    { x: 0, y: 0, width: 2000, height: 0.1 },
    { x: 0, y: 0, width: 100000, height: 0.1 },
    { x: 100, y: 0, width: 0.1, height: 2000 },
  ])(
    "rasterizes a thin area selection $width x $height cm and saves its PNG",
    async ({ x, y, width, height }) => {
      const directory = await makeTempDirectory("house-plan-comments-thin-");
      const planPath = join(directory, "plan.houseplan.json");
      const plan = groundPlan();
      const { savePlan } = await import(
        "../src/modules/filesystem/plan-file.js"
      );
      await savePlan(planPath, plan);
      const paths = commentsPathsFor(planPath);
      const levelId = plan.levels[0]?.id ?? "";
      const created = await createCommentOnDisk(
        paths,
        {
          target: {
            kind: "area",
            levelId,
            boundsCm: { x, y, width, height },
          },
          text: "Thin selection",
          author: "owner",
        },
        fixedClock(),
      );
      const attachment = created.thread.messages[0]?.attachment ?? "";
      expect(attachment).toMatch(/^note-.*-[a-f0-9]{16}\.png$/u);
      const bytes = await readFile(join(paths.assetsDir, attachment));
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(bytes.readUInt32BE(16)).toBeGreaterThan(0);
      expect(bytes.readUInt32BE(20)).toBeGreaterThanOrEqual(1);
      expect(bytes.readUInt32BE(20)).toBeLessThanOrEqual(16384);
    },
    20000,
  );

  it("decodes legacy v1 sidecars without attachment or drawing unchanged", () => {
    const plan = groundPlan();
    const legacyThread = {
      id: "legacy-thread",
      status: "open",
      target: {
        kind: "area",
        levelId: levelIdFor(plan),
        boundsCm: { x: 100, y: 100, width: 300, height: 200 },
        elements: [],
      },
      messages: [
        {
          id: "legacy-message",
          author: "owner",
          createdAt: "2026-01-01T00:00:00.000Z",
          text: "Old note",
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const decoded = decodeCommentSidecar({
      schemaVersion: 1,
      planRevision: plan.revision,
      eventSeq: 1,
      threads: [legacyThread],
      events: [],
    });
    expect(Either.isRight(decoded)).toBe(true);
    if (Either.isRight(decoded)) {
      const message = decoded.right.threads[0]?.messages[0];
      expect(message).toEqual(legacyThread.messages[0]);
      expect(message && "drawing" in message).toBe(false);
      expect(message && "attachment" in message).toBe(false);
    }
    const imported = decodeImportedThreads({
      schemaVersion: 1,
      threads: [legacyThread],
    });
    expect(Either.isRight(imported)).toBe(true);
    if (Either.isRight(imported))
      expect(imported.right[0]?.messages[0]).toEqual(legacyThread.messages[0]);
    expect(
      Either.isLeft(
        decodeCommentSidecar({
          schemaVersion: 1,
          planRevision: plan.revision,
          eventSeq: 1,
          threads: [
            {
              ...legacyThread,
              messages: [
                {
                  ...legacyThread.messages[0],
                  attachment: "notes/shot.png",
                },
              ],
            },
          ],
          events: [],
        }),
      ),
    ).toBe(true);
    expect(
      Either.isLeft(
        decodeCommentSidecar({
          schemaVersion: 1,
          planRevision: plan.revision,
          eventSeq: 1,
          threads: [
            {
              ...legacyThread,
              messages: [
                {
                  ...legacyThread.messages[0],
                  drawing: {
                    strokes: [
                      { points: [{ x: Number.POSITIVE_INFINITY, y: 120 }] },
                    ],
                  },
                },
              ],
            },
          ],
          events: [],
        }),
      ),
    ).toBe(true);
  });

  it("preserves drawings and ignores client attachments through CommentImportMerge", () => {
    const plan = groundPlan();
    const timestamp = "2026-01-01T00:00:00.000Z";
    const exportedThread = {
      id: "imported-area",
      status: "open",
      target: {
        kind: "area",
        levelId: levelIdFor(plan),
        boundsCm: { x: 100, y: 100, width: 300, height: 200 },
        elements: [],
      },
      messages: [
        {
          id: "imported-message",
          author: "owner",
          createdAt: timestamp,
          text: "Drawn note",
          drawing: validDrawing,
          attachment: "note-imported-area-12345678.png",
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const merged = expectOk(
      importComments(
        plan,
        emptySidecar(plan.revision),
        { schemaVersion: 1, threads: [exportedThread] },
        fixedClock(),
      ),
    );
    const storedMessage = merged.sidecar.threads[0]?.messages[0];
    expect(storedMessage?.drawing).toEqual(validDrawing);
    expect(storedMessage?.attachment).toBeUndefined();

    const followUp = {
      ...exportedThread,
      updatedAt: "2026-01-02T00:00:00.000Z",
      messages: [
        ...exportedThread.messages,
        {
          id: "imported-second",
          author: "agent",
          createdAt: "2026-01-02T00:00:00.000Z",
          text: "Agent reply",
          attachment: "note-imported-area-second.png",
        },
      ],
    };
    const mergedAgain = expectOk(
      importComments(
        plan,
        merged.sidecar,
        { schemaVersion: 1, threads: [followUp] },
        fixedClock(),
      ),
    );
    expect(mergedAgain.sidecar.threads[0]?.messages).toHaveLength(2);
    expect(
      mergedAgain.sidecar.threads[0]?.messages[1]?.attachment,
    ).toBeUndefined();
  });

  it("rejects out-of-bounds imported drawings and drawings on non-area threads", () => {
    const plan = groundPlan();
    const timestamp = "2026-01-01T00:00:00.000Z";
    const exportedThread = {
      id: "imported-area",
      status: "open",
      target: {
        kind: "area",
        levelId: levelIdFor(plan),
        boundsCm: { x: 100, y: 100, width: 300, height: 200 },
        elements: [],
      },
      messages: [
        {
          id: "imported-message",
          author: "owner",
          createdAt: timestamp,
          text: "Drawn note",
          drawing: validDrawing,
          attachment: "note-imported-area-12345678.png",
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const outOfBounds = {
      ...exportedThread,
      id: "bad-area",
      messages: [
        {
          ...exportedThread.messages[0],
          id: "bad-message",
          drawing: {
            strokes: [{ points: [{ x: 500, y: 120 }] }],
          },
        },
      ],
    };
    expectFailure(
      importComments(
        plan,
        emptySidecar(plan.revision),
        { schemaVersion: 1, threads: [outOfBounds] },
        fixedClock(),
      ),
      "invalid_input",
    );

    const nonArea = {
      id: "bad-plan-thread",
      status: "open",
      target: { kind: "plan" },
      messages: [
        {
          id: "bad-plan-message",
          author: "owner",
          createdAt: timestamp,
          text: "Plan note",
          drawing: validDrawing,
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    expectFailure(
      importComments(
        plan,
        emptySidecar(plan.revision),
        { schemaVersion: 1, threads: [nonArea] },
        fixedClock(),
      ),
      "invalid_input",
    );
  });

  it("bounds the number of newly imported area drawings in the domain merge", () => {
    const plan = groundPlan();
    const timestamp = "2026-01-01T00:00:00.000Z";
    const threads = Array.from({ length: 101 }, (_, index) => ({
      id: `cap-thread-${index}`,
      status: "open",
      target: { ...areaTarget(plan), elements: [] },
      messages: [
        {
          id: `cap-message-${index}`,
          author: "owner",
          createdAt: timestamp,
          text: "Drawn note",
          drawing: validDrawing,
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: timestamp,
      updatedAt: timestamp,
    }));
    const imported = importComments(
      plan,
      emptySidecar(plan.revision),
      { schemaVersion: 1, threads },
      fixedClock(),
    );
    expect(Either.isLeft(imported)).toBe(true);
    if (Either.isLeft(imported)) {
      expect(imported.left.type).toBe("invalid_input");
      expect(imported.left.message).toContain("at most 100");
    }
  });

  it("rejects an imported drawing outside the retained area bounds without writing assets or the sidecar", async () => {
    const directory = await makeTempDirectory(
      "house-plan-comments-retained-bounds-",
    );
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    const { savePlan } = await import("../src/modules/filesystem/plan-file.js");
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const timestamp = "2026-01-01T00:00:00.000Z";
    const existingThread: CommentThread = {
      id: threadId("area-retained"),
      status: "open",
      target: {
        kind: "area",
        levelId: levelIdFor(plan),
        boundsCm: { x: 0, y: 0, width: 100, height: 100 },
        elements: [],
      },
      messages: [
        {
          id: MessageIdSchema.make("existing-message"),
          author: "owner",
          createdAt: timestamp,
          text: "Existing area note",
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await saveSidecarFile(paths.sidecarPath, {
      schemaVersion: 1,
      planRevision: plan.revision,
      eventSeq: 1,
      threads: [existingThread],
      events: [],
    });
    const originalSidecar = await readFile(paths.sidecarPath, "utf8");
    const importPath = join(directory, "out-of-retained-bounds.json");
    await writeFile(
      importPath,
      JSON.stringify({
        schemaVersion: 1,
        threads: [
          {
            ...existingThread,
            target: {
              ...existingThread.target,
              boundsCm: { x: 200, y: 200, width: 100, height: 100 },
            },
            updatedAt: "2026-01-02T00:00:00.000Z",
            messages: [
              ...existingThread.messages,
              {
                id: "new-message",
                author: "agent",
                createdAt: "2026-01-02T00:00:00.000Z",
                text: "Outside retained bounds",
                drawing: { strokes: [{ points: [{ x: 250, y: 250 }] }] },
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    await expect(
      importCommentsOnDisk(paths, importPath, fixedClock()),
    ).rejects.toMatchObject({ type: "invalid_input" });
    expect(await readFile(paths.sidecarPath, "utf8")).toBe(originalSidecar);
    await expect(readdir(paths.assetsDir)).rejects.toThrow();
  });

  it("rejects importing drawings or attachments into a retained plan-wide thread", async () => {
    const directory = await makeTempDirectory(
      "house-plan-comments-retained-plan-",
    );
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    const { savePlan } = await import("../src/modules/filesystem/plan-file.js");
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const timestamp = "2026-01-01T00:00:00.000Z";
    const existingThread: CommentThread = {
      id: threadId("plan-retained"),
      status: "open",
      target: { kind: "plan" },
      messages: [
        {
          id: MessageIdSchema.make("existing-plan-message"),
          author: "owner",
          createdAt: timestamp,
          text: "Plan-wide note",
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await saveSidecarFile(paths.sidecarPath, {
      schemaVersion: 1,
      planRevision: plan.revision,
      eventSeq: 1,
      threads: [existingThread],
      events: [],
    });
    const originalSidecar = await readFile(paths.sidecarPath, "utf8");
    const importedAreaTarget = {
      kind: "area",
      levelId: levelIdFor(plan),
      boundsCm: { x: 100, y: 100, width: 300, height: 200 },
      elements: [],
    };
    const importWithNewMessage = async (
      fileName: string,
      newMessage: Record<string, unknown>,
    ): Promise<string> => {
      const importPath = join(directory, fileName);
      await writeFile(
        importPath,
        JSON.stringify({
          schemaVersion: 1,
          threads: [
            {
              ...existingThread,
              target: importedAreaTarget,
              updatedAt: "2026-01-02T00:00:00.000Z",
              messages: [
                ...existingThread.messages,
                {
                  id: "new-plan-message",
                  author: "agent",
                  createdAt: "2026-01-02T00:00:00.000Z",
                  text: "New media",
                  ...newMessage,
                },
              ],
            },
          ],
        }),
        "utf8",
      );
      return importPath;
    };
    const drawingImport = await importWithNewMessage("plan-drawing.json", {
      drawing: { strokes: [{ points: [{ x: 150, y: 150 }] }] },
    });
    await expect(
      importCommentsOnDisk(paths, drawingImport, fixedClock()),
    ).rejects.toMatchObject({ type: "invalid_input" });
    const attachmentImport = await importWithNewMessage(
      "plan-attachment.json",
      {
        attachment: "note-plan-12345678.png",
      },
    );
    await expect(
      importCommentsOnDisk(paths, attachmentImport, fixedClock()),
    ).rejects.toMatchObject({ type: "invalid_input" });
    expect(await readFile(paths.sidecarPath, "utf8")).toBe(originalSidecar);
    await expect(readdir(paths.assetsDir)).rejects.toThrow();
  });

  it("rasterizes a new imported drawing inside the retained area bounds while preserving existing messages", async () => {
    const directory = await makeTempDirectory(
      "house-plan-comments-retained-valid-",
    );
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    const { savePlan } = await import("../src/modules/filesystem/plan-file.js");
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const timestamp = "2026-01-01T00:00:00.000Z";
    const legacyDrawing = {
      strokes: [{ points: [{ x: 250, y: 250 }] }],
    };
    const existingThread: CommentThread = {
      id: threadId("area-retained-valid"),
      status: "open",
      target: {
        kind: "area",
        levelId: levelIdFor(plan),
        boundsCm: { x: 0, y: 0, width: 100, height: 100 },
        elements: [],
      },
      messages: [
        {
          id: MessageIdSchema.make("existing-legacy-message"),
          author: "owner",
          createdAt: timestamp,
          text: "Legacy out-of-bounds drawing",
          drawing: legacyDrawing,
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await saveSidecarFile(paths.sidecarPath, {
      schemaVersion: 1,
      planRevision: plan.revision,
      eventSeq: 1,
      threads: [existingThread],
      events: [],
    });
    const importPath = join(directory, "valid-retained.json");
    await writeFile(
      importPath,
      JSON.stringify({
        schemaVersion: 1,
        threads: [
          {
            ...existingThread,
            target: {
              ...existingThread.target,
              boundsCm: { x: 200, y: 200, width: 100, height: 100 },
            },
            updatedAt: "2026-01-02T00:00:00.000Z",
            messages: [
              ...existingThread.messages,
              {
                id: "new-inside-retained",
                author: "agent",
                createdAt: "2026-01-02T00:00:00.000Z",
                text: "Inside retained bounds",
                drawing: { strokes: [{ points: [{ x: 50, y: 50 }] }] },
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    await importCommentsOnDisk(paths, importPath, fixedClock());
    const persisted = await loadSidecarFile(paths.sidecarPath);
    const persistedThread = persisted.threads[0];
    expect(persistedThread?.target).toMatchObject({
      kind: "area",
      boundsCm: { x: 0, y: 0, width: 100, height: 100 },
    });
    const existingMessage = persistedThread?.messages[0];
    expect(existingMessage?.attachment).toBeUndefined();
    expect(existingMessage?.drawing).toEqual(legacyDrawing);
    const newMessage = persistedThread?.messages[1];
    expect(newMessage?.drawing).toEqual({
      strokes: [{ points: [{ x: 50, y: 50 }] }],
    });
    const attachment = newMessage?.attachment ?? "";
    expect(attachment).toMatch(
      /^note-area-retained-valid-new-inside-retained-[a-f0-9]{16}\.png$/u,
    );
    expect(await readdir(paths.assetsDir)).toEqual([attachment]);
    const bytes = await readFile(join(paths.assetsDir, attachment));
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  });

  it("refuses to overwrite an existing area note PNG with different contents on import", async () => {
    const directory = await makeTempDirectory(
      "house-plan-comments-area-conflict-",
    );
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    const { savePlan } = await import("../src/modules/filesystem/plan-file.js");
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const timestamp = "2026-01-01T00:00:00.000Z";
    const importPath = join(directory, "area-conflict.json");
    await writeFile(
      importPath,
      JSON.stringify({
        schemaVersion: 1,
        threads: [
          {
            id: threadId("area-conflict"),
            status: "open",
            target: { ...areaTarget(plan), elements: [] },
            messages: [
              {
                id: "conflict-message",
                author: "owner",
                createdAt: timestamp,
                text: "Area note with deterministic asset",
                drawing: validDrawing,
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
    await importCommentsOnDisk(paths, importPath, fixedClock());
    const firstSidecar = await loadSidecarFile(paths.sidecarPath);
    const attachment = firstSidecar.threads[0]?.messages[0]?.attachment ?? "";
    const assetPath = join(paths.assetsDir, attachment);
    await writeFile(assetPath, Buffer.from("different"));
    await saveSidecarFile(paths.sidecarPath, emptySidecar(plan.revision));
    await expect(
      importCommentsOnDisk(paths, importPath, fixedClock()),
    ).rejects.toMatchObject({ type: "invalid_input" });
    expect((await loadSidecarFile(paths.sidecarPath)).threads).toEqual([]);
    expect((await readFile(assetPath)).toString()).toBe("different");
    expect(await readdir(paths.assetsDir)).toEqual([attachment]);
  });

  it("returns a typed failure when asked to remove an asset with an unsafe filename", async () => {
    const directory = await makeTempDirectory(
      "house-plan-comments-remove-invalid-",
    );
    const paths = commentsPathsFor(join(directory, "plan.houseplan.json"));
    const removed = await removeCommentAsset(paths, "../escape.png");
    expect(Either.isLeft(removed)).toBe(true);
    if (Either.isLeft(removed)) expect(removed.left.type).toBe("invalid_input");
  });

  it("removes an existing generated asset and treats a missing asset as success", async () => {
    const directory = await makeTempDirectory(
      "house-plan-comments-remove-valid-",
    );
    const paths = commentsPathsFor(join(directory, "plan.houseplan.json"));
    const missing = await removeCommentAsset(paths, "note-missing.png");
    expect(Either.isRight(missing)).toBe(true);
    await writeCommentAsset(
      paths,
      "note-existing.png",
      Buffer.from("asset-bytes"),
    );
    const removed = await removeCommentAsset(paths, "note-existing.png");
    expect(Either.isRight(removed)).toBe(true);
    await expect(
      readFile(join(paths.assetsDir, "note-existing.png")),
    ).rejects.toThrow();
  });

  it("removes created area note PNGs when the sidecar commit fails", async () => {
    const directory = await makeTempDirectory(
      "house-plan-comments-rollback-ok-",
    );
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    const { savePlan } = await import("../src/modules/filesystem/plan-file.js");
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const levelId = plan.levels[0]?.id ?? "";
    await expect(
      createCommentOnDisk(
        paths,
        {
          target: {
            kind: "area",
            levelId,
            boundsCm: { x: 100, y: 100, width: 300, height: 200 },
          },
          text: "Commit will fail",
          author: "owner",
        },
        fixedClock(),
        () => {
          throw new Error("sidecar write blocked");
        },
      ),
    ).rejects.toMatchObject({ type: "internal" });
    expect(await readdir(paths.assetsDir)).toEqual([]);
    expect((await loadSidecarFile(paths.sidecarPath)).threads).toEqual([]);
  }, 20000);

  it("surfaces area note PNG rollback failures when a created asset cannot be removed", async () => {
    const directory = await makeTempDirectory(
      "house-plan-comments-rollback-failed-",
    );
    const planPath = join(directory, "plan.houseplan.json");
    const plan = groundPlan();
    const { savePlan } = await import("../src/modules/filesystem/plan-file.js");
    await savePlan(planPath, plan);
    const paths = commentsPathsFor(planPath);
    const levelId = plan.levels[0]?.id ?? "";
    let failure: unknown;
    try {
      await createCommentOnDisk(
        paths,
        {
          target: {
            kind: "area",
            levelId,
            boundsCm: { x: 100, y: 100, width: 300, height: 200 },
          },
          text: "Rollback blocked",
          author: "owner",
        },
        fixedClock(),
        () => {
          const [filename] = readdirSync(paths.assetsDir);
          const assetPath = join(paths.assetsDir, filename ?? "");
          unlinkSync(assetPath);
          mkdirSync(assetPath);
          throw new Error("sidecar write blocked");
        },
      );
    } catch (cause) {
      failure = cause;
    }
    if (!(failure instanceof CommentsError)) {
      expect(failure).toBeInstanceOf(CommentsError);
      return;
    }
    expect(failure.type).toBe("internal");
    expect(failure.message).toContain("Cannot write comments sidecar");
    expect(failure.message).toContain("rollback could not remove");
    expect(failure.message).toContain("Cannot remove comment asset");
    expect(failure.hint).toContain("manual cleanup");
    expect(await readdir(paths.assetsDir)).toHaveLength(1);
  }, 20000);
});
