import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const exec = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const bin = resolve(root, "dist/bin.js");

const run = async (...args: string[]) => {
  try {
    const { stdout, stderr } = await exec(process.execPath, [bin, ...args]);
    return { status: 0, stdout, stderr };
  } catch (cause) {
    const error = cause as { code?: number; stdout?: string; stderr?: string };
    return {
      status: error.code ?? 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
    };
  }
};

beforeAll(async () => {
  await exec("pnpm", ["build"], { cwd: root });
});

describe("furniture CLI", () => {
  let directory: string;
  let catalog: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "house-plan-furniture-"));
    catalog = join(directory, "furniture.json");
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("discovers furniture and searches, limits and projects built-in presets", async () => {
    const commands = await run("commands");
    expect(JSON.parse(commands.stdout).data.commands).toContain(
      "furniture list [--catalog FILE] [--search TEXT] [--limit N] [--fields LIST]",
    );
    const listed = await run(
      "furniture",
      "list",
      "--catalog",
      catalog,
      "--search",
      "kitchen.base",
      "--limit",
      "2",
      "--fields",
      "id,width,depth",
    );
    expect(listed).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(listed.stdout)).toMatchObject({
      ok: true,
      type: "furniture.list",
      schemaVersion: 1,
      data: {
        presets: [
          { id: "kitchen.base.20", width: 20, depth: 60 },
          { id: "kitchen.base.30", width: 30, depth: 60 },
        ],
      },
    });
    const help = await run("furniture", "add", "--help");
    expect(help.stdout).toContain("--extends");
    expect(help.stdout).toContain("--height");
    expect(help.stdout).toContain("--label");
    expect(help.stdout).toContain("Examples");
    expect(await readdir(directory)).toEqual([]);
  });

  it("stores only custom definitions and preserves bytes on rejected changes", async () => {
    const add = (...args: string[]) =>
      run("furniture", "add", "--catalog", catalog, ...args);
    const remove = (id: string) =>
      run("furniture", "remove", "--catalog", catalog, "--id", id);

    expect(
      await add("--id", "compact", "--extends", "sofa", "--width", "190.5"),
    ).toMatchObject({ status: 0, stderr: "" });
    expect(
      await add(
        "--id",
        "guest",
        "--extends",
        "compact",
        "--label",
        "Guest sofa",
      ),
    ).toMatchObject({ status: 0, stderr: "" });
    const shown = await run(
      "furniture",
      "show",
      "--id",
      "guest",
      "--catalog",
      catalog,
    );
    expect(JSON.parse(shown.stdout).data).toMatchObject({
      id: "guest",
      extends: "compact",
      kind: "sofa",
      label: "Guest sofa",
      width: 190.5,
      height: 88,
      ergonomics: expect.arrayContaining([expect.stringContaining("45-60 cm")]),
    });

    const bytes = await readFile(catalog, "utf8");
    expect(JSON.parse(bytes)).toEqual({
      schemaVersion: 1,
      presets: [
        { id: "compact", extends: "sofa", width: 190.5 },
        { id: "guest", extends: "compact", label: "Guest sofa" },
      ],
    });
    for (const rejected of [
      await remove("sofa"),
      await remove("compact"),
      await add("--id", "guest", "--extends", "sofa"),
      await add("--id", "bad", "--extends", "sofa", "--width", "190.55"),
      await add("--id", "standalone", "--width", "60", "--depth", "40"),
      await add(
        "--id",
        "missing-label",
        "--width",
        "60",
        "--depth",
        "40",
        "--height",
        "80",
      ),
      await add(
        "--id",
        "bad-height",
        "--width",
        "60",
        "--depth",
        "40",
        "--height",
        "0",
      ),
    ]) {
      expect(rejected).toMatchObject({ status: 2, stdout: "" });
      expect(JSON.parse(rejected.stderr).error.type).toBe("invalid_input");
    }
    expect(await readFile(catalog, "utf8")).toBe(bytes);
    expect(await readdir(directory)).toEqual(["furniture.json"]);
    expect(await remove("guest")).toMatchObject({ status: 0 });
    expect(await remove("compact")).toMatchObject({ status: 0 });
    expect(await remove("compact")).toMatchObject({ status: 5, stdout: "" });
    expect(
      await add("--id", "compact", "--extends", "sofa", "--height", "92"),
    ).toMatchObject({ status: 0, stderr: "" });
    expect(
      await add(
        "--id",
        "standalone",
        "--label",
        "Standalone unit",
        "--width",
        "60",
        "--depth",
        "40",
        "--height",
        "80",
      ),
    ).toMatchObject({ status: 0, stderr: "" });
    const standalone = await run(
      "furniture",
      "show",
      "--id",
      "standalone",
      "--catalog",
      catalog,
    );
    expect(JSON.parse(standalone.stdout).data).toMatchObject({
      id: "standalone",
      label: "Standalone unit",
      width: 60,
      depth: 40,
      height: 80,
    });
  });

  it("resolves preset defaults and explicit overrides before applying a batch", async () => {
    const plan = join(directory, "plan.json");
    const input = join(directory, "operations.json");
    await writeFile(
      catalog,
      JSON.stringify({
        schemaVersion: 1,
        presets: [
          {
            id: "guest",
            extends: "bed.140x200",
            clearance: { front: 25, back: 0, left: 0, right: 0 },
          },
        ],
      }),
    );
    expect(await run("init", "--out", plan)).toMatchObject({ status: 0 });
    await writeFile(
      input,
      JSON.stringify([
        { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
        {
          kind: "object.upsert",
          level: "ground",
          entity: {
            name: "Guest bed",
            preset: "guest",
            center: { x: 200, y: 200 },
            rotation: 90,
            label: "",
            depth: 215,
          },
        },
        {
          kind: "object.upsert",
          level: "ground",
          entity: {
            name: "Spare bed",
            preset: "guest",
            center: { x: 600, y: 200 },
            rotation: 0,
            kind: "bed_single",
            width: 102,
            height: 85,
            clearance: { front: 0, back: 0, left: 0, right: 0 },
          },
        },
      ]),
    );
    const args = [
      "apply",
      "--plan",
      plan,
      "--input",
      input,
      "--expected-revision",
      "0",
      "--catalog",
      catalog,
    ];
    const original = await readFile(plan, "utf8");
    const dryRun = await run(...args, "--dry-run");
    expect(dryRun).toMatchObject({
      status: 0,
      stderr: "",
    });
    expect(JSON.parse(dryRun.stdout).data.ergonomics).toEqual([
      {
        preset: "guest",
        guidelines: expect.arrayContaining([
          expect.stringContaining("60-75 cm"),
        ]),
      },
    ]);
    expect(await readFile(plan, "utf8")).toBe(original);
    const applied = await run(...args);
    expect(applied).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(applied.stdout).data.ergonomics).toHaveLength(1);
    const persisted = await readFile(plan, "utf8");
    const { objects } = JSON.parse(persisted).storeys[0];
    expect(objects).toMatchObject([
      {
        name: "Guest bed",
        label: "",
        kind: "bed_double",
        width: 155,
        depth: 215,
        height: 100,
        rotation: 90,
        clearance: { front: 25 },
      },
      {
        name: "Spare bed",
        kind: "bed_single",
        width: 102,
        depth: 209,
        height: 85,
        clearance: { front: 0 },
      },
    ]);
    expect(
      objects.every(
        (object: object) => !("preset" in object) && !("ergonomics" in object),
      ),
    ).toBe(true);
    await writeFile(
      input,
      JSON.stringify([
        {
          kind: "object.upsert",
          level: "ground",
          entity: {
            name: "Unknown",
            preset: "missing",
            center: { x: 0, y: 0 },
            rotation: 0,
          },
        },
      ]),
    );
    const rejected = await run(
      "apply",
      "--plan",
      plan,
      "--input",
      input,
      "--expected-revision",
      "1",
      "--catalog",
      catalog,
    );
    expect(rejected).toMatchObject({ status: 2, stdout: "" });
    expect(JSON.parse(rejected.stderr).error.message).toContain("missing");
    expect(await readFile(plan, "utf8")).toBe(persisted);
  });
});
