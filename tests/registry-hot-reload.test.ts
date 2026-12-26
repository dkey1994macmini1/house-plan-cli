import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ServedProject,
  startCommentsServer,
  type VersionsServicePort,
} from "../src/modules/comments/index.js";
import { savePlan } from "../src/modules/filesystem/plan-file.js";
import { groundPlan } from "./comments-fixture.js";

const stubVersions: VersionsServicePort = {
  list: async () => [],
  save: async () => {
    throw new Error("not used");
  },
  revert: async () => {
    throw new Error("not used");
  },
};

const makeServedProject = (dir: string, slug: string): ServedProject => {
  const planPath = join(dir, `${slug}.houseplan.json`);
  return {
    slug,
    name: slug,
    agentLabel: "agent",
    paths: {
      planPath,
      sidecarPath: `${planPath}.comments.json`,
      assetsDir: `${planPath}.comments-assets`,
      versionsDir: `${planPath}.versions`,
    },
  };
};

describe("comments serve registry hot-reload", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("serves a newly added project without restarting the server", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hp-hot-reload-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));

    const projA = makeServedProject(dir, "alpha");
    const projB = makeServedProject(dir, "beta");
    const plan = groundPlan();
    await savePlan(projA.paths.planPath, plan);
    await savePlan(projB.paths.planPath, plan);

    let nextSnapshot: {
      projects: readonly ServedProject[];
      activeProject?: string;
    } | null = null;

    const server = await startCommentsServer({
      projects: [projA],
      activeProject: "alpha",
      reloadRegistry: async () => {
        const snapshot = nextSnapshot;
        nextSnapshot = null;
        return snapshot;
      },
      versions: stubVersions,
      port: 0,
    });
    cleanups.push(() => server.close());

    const before = await fetch(`${server.url}p/beta/`);
    expect(before.status).toBe(404);

    nextSnapshot = { projects: [projA, projB], activeProject: "alpha" };

    const after = await fetch(`${server.url}p/beta/`);
    expect(after.status).toBe(200);
    const html = await after.text();
    expect(html).toContain("beta");
  });
});
