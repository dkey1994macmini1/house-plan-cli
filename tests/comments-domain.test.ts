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
import {
  appendReply,
  applyProposalChange,
  applyProposalOnDisk,
  approveCommentOnDisk,
  type CommentSidecar,
  CommentsError,
  type CommentThread,
  changeThreadStatus,
  commentsPathsFor,
  createThread,
  decideProposal,
  emptySidecar,
  importComments,
  listComments,
  proposeChanges,
  proposeCommentOnDisk,
  resolveThreads,
} from "../src/modules/comments/index.js";
import {
  loadSidecarFile,
  saveSidecarFile,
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
