import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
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

beforeAll(async () => {
  await execFileAsync("pnpm", ["build"], { cwd: root });
});

describe("house-plan executable", () => {
  it("refuses to overwrite an existing plan during init", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "house-plan-init-existing-"),
    );
    const planPath = join(directory, "plan.json");
    await writeFile(planPath, '{"keep":true}\n', "utf8");

    const result = await runCli("init", "--out", planPath);

    expect(result).toMatchObject({ status: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      ok: false,
      error: { type: "invalid_input" },
    });
    expect(await readFile(planPath, "utf8")).toBe('{"keep":true}\n');
  });

  it("rejects a persisted plan outside the HousePlan schema", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-invalid-plan-"));
    const planPath = join(directory, "plan.json");
    await writeFile(
      planPath,
      JSON.stringify({
        schemaVersion: 1,
        revision: 0,
        levels: [],
        storeys: [{}],
      }),
      "utf8",
    );

    const result = await runCli("validate", "--plan", planPath);

    expect(result).toMatchObject({ status: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      ok: false,
      error: { type: "invalid_input" },
    });
  });

  it("applies the operation template fixtures as valid batches", async () => {
    const templates = join(root, "tests/fixtures");
    for (const template of ["ground-shell.json", "two-storey-stairs.json"]) {
      const directory = await mkdtemp(join(tmpdir(), "house-plan-template-"));
      const planPath = join(directory, "plan.json");
      expect((await runCli("init", "--out", planPath)).status).toBe(0);

      const applied = await runCli(
        "apply",
        "--plan",
        planPath,
        "--input",
        join(templates, template),
        "--expected-revision",
        "0",
      );

      expect(applied, template).toMatchObject({ status: 0, stderr: "" });
    }
  });

  it("renders an invalid plan only as an explicit draft that carries its diagnostics", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-draft-"));
    const planPath = join(directory, "plan.json");
    const svgPath = join(directory, "draft.svg");
    await writeFile(
      planPath,
      JSON.stringify({
        schemaVersion: 1,
        revision: 3,
        levels: [{ id: "level-1", name: "ground", elevationCm: 0, order: 0 }],
        storeys: [
          {
            id: "storey-1",
            levelId: "level-1",
            walls: [],
            rooms: [
              {
                id: "room-1",
                name: "floating",
                type: "living",
                seed: { x: 100, y: 100 },
              },
            ],
            openings: [],
            objects: [],
            stairs: [],
            voids: [],
            annotations: [],
            dimensions: [],
          },
        ],
      }),
      "utf8",
    );
    const renderArgs = ["render", "--plan", planPath, "--level", "ground"];

    const refused = await runCli(...renderArgs, "--out", svgPath);
    const draft = await runCli(
      ...renderArgs,
      "--out",
      svgPath,
      "--allow-invalid",
    );

    expect(refused).toMatchObject({ status: 2, stdout: "" });
    expect(draft).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(draft.stdout)).toMatchObject({
      ok: true,
      type: "plan.rendered",
      meta: {
        revision: 3,
        diagnostics: [expect.objectContaining({ code: "ROOM_FACE_NOT_FOUND" })],
      },
    });
    expect(await readFile(svgPath, "utf8")).toContain("<svg");
  });

  it("rejects an operation with an unsupported opening variant", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "house-plan-opening-variant-"),
    );
    const planPath = join(directory, "plan.json");
    const operationsPath = join(directory, "operations.json");
    await writeFile(
      operationsPath,
      JSON.stringify([
        { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
        {
          kind: "opening.upsert",
          level: "ground",
          entity: {
            name: "bad-door",
            wall: "missing",
            type: "door",
            variant: "singlee",
            offset: 10,
            width: 90,
          },
        },
      ]),
      "utf8",
    );
    expect((await runCli("init", "--out", planPath)).status).toBe(0);

    const result = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      operationsPath,
      "--expected-revision",
      "0",
    );

    expect(result).toMatchObject({ status: 2, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      ok: false,
      error: {
        type: "invalid_input",
        message: expect.stringContaining("unsupported door variant"),
      },
    });
  });

  it("emits its Effect-derived JSON Schema through stdout", async () => {
    const result = await runCli("schema");
    const envelope = JSON.parse(result.stdout) as {
      ok: boolean;
      data: Record<string, unknown>;
    };
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(envelope.ok).toBe(true);
    expect(envelope.data.$schema).toBe(
      "http://json-schema.org/draft-07/schema#",
    );
  });

  it("writes invalid operation input only to stderr with exit code 2", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-cli-"));
    const plan = join(directory, "plan.json");
    const invalid = join(directory, "invalid.json");
    await writeFile(invalid, "{broken", "utf8");
    expect(await runCli("init", "--out", plan)).toMatchObject({
      status: 0,
      stderr: "",
    });
    const result = await runCli(
      "apply",
      "--plan",
      plan,
      "--input",
      invalid,
      "--expected-revision",
      "0",
    );
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toMatchObject({
      ok: false,
      error: { type: "invalid_input" },
    });
    expect(JSON.parse(await readFile(plan, "utf8"))).toMatchObject({
      revision: 0,
    });
  });
  it("reports missing levels as not_found rather than revision_conflict", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "house-plan-missing-level-"),
    );
    const planPath = join(directory, "plan.json");
    const operationsPath = join(directory, "operations.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    const original = await readFile(planPath, "utf8");
    await writeFile(
      operationsPath,
      JSON.stringify([
        {
          kind: "wall.upsert",
          level: "missing",
          entity: {
            name: "wall",
            a: { x: 0, y: 0 },
            b: { x: 100, y: 0 },
            thickness: 20,
            kind: "exterior",
          },
        },
      ]),
      "utf8",
    );
    const result = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      operationsPath,
      "--expected-revision",
      "0",
    );
    expect(result).toMatchObject({ status: 5, stdout: "" });
    expect(JSON.parse(result.stderr)).toMatchObject({
      ok: false,
      error: { type: "not_found", message: "Unknown level 'missing'" },
    });
    expect(await readFile(planPath, "utf8")).toBe(original);
  });

  it("keeps parser failures on a single structured stderr line", async () => {
    for (const args of [
      ["not-command"],
      [
        "apply",
        "--plan",
        "missing.json",
        "--input",
        "missing.json",
        "--expected-revision",
        "nope",
      ],
    ]) {
      const result = await runCli(...args);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      const lines = result.stderr.trim().split("\n");
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0] ?? "")).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
    }
  });

  it("applies and renders the open-plan reference with a direct stair-to-dining entry", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-reference-"));
    const planPath = join(directory, "plan.json");
    const svgPath = join(directory, "ground.svg");
    const operations = JSON.parse(
      await readFile(
        join(root, "examples/reference-ground-floor-ops.json"),
        "utf8",
      ),
    ) as Array<{
      kind: string;
      level?: string;
      entity?: {
        name?: string;
        wall?: string;
        a?: { x: number; y: number };
        b?: { x: number; y: number };
      };
    }>;
    expect(operations).toContainEqual(
      expect.objectContaining({
        kind: "opening.upsert",
        entity: expect.objectContaining({ name: "front-entry", wall: "south" }),
      }),
    );
    expect(operations).toContainEqual(
      expect.objectContaining({
        kind: "opening.upsert",
        entity: expect.objectContaining({
          name: "stairs-porch-door",
          offset: 60,
        }),
      }),
    );
    expect(operations).toContainEqual(
      expect.objectContaining({
        kind: "opening.upsert",
        entity: expect.objectContaining({
          name: "kitchen-to-dining-door",
          wall: "dining-north",
        }),
      }),
    );
    expect(operations).toContainEqual(
      expect.objectContaining({
        kind: "opening.upsert",
        entity: expect.objectContaining({
          name: "stair-dining-door",
          wall: "stair-north",
        }),
      }),
    );
    expect(operations).toContainEqual(
      expect.objectContaining({
        kind: "wall.upsert",
        entity: expect.objectContaining({
          name: "dining-living-stub",
          b: { x: 600, y: 560 },
        }),
      }),
    );
    expect(
      operations.some(
        (operation) => operation.entity?.wall === "dining-living-stub",
      ),
    ).toBe(false);
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    const applied = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      join(root, "examples/reference-ground-floor-ops.json"),
      "--expected-revision",
      "0",
    );
    expect(applied).toMatchObject({ status: 0, stderr: "" });
    const report = await runCli("report", "--plan", planPath);
    expect(report.status).toBe(0);
    const envelope = JSON.parse(report.stdout) as {
      data: {
        valid: boolean;
        plan: {
          storeys: Array<{
            rooms: Array<{
              name: string;
              bounds: { x: number; width: number };
            }>;
          }>;
        };
      };
    };
    expect(envelope.data.valid).toBe(true);
    const ground = envelope.data.plan.storeys[0];
    expect(
      ground?.rooms.find((room) => room.name === "dining")?.bounds,
    ).toMatchObject({ x: 350, width: 250 });
    expect(
      ground?.rooms.find((room) => room.name === "living")?.bounds,
    ).toMatchObject({ x: 600, width: 300 });
    const render = await runCli(
      "render",
      "--plan",
      planPath,
      "--level",
      "ground",
      "--out",
      svgPath,
    );
    expect(render).toMatchObject({ status: 0, stderr: "" });
    const svg = await readFile(svgPath, "utf8");
    expect(svg).toContain("<svg");
    expect(svg).toContain('x1="600" y1="-500" x2="600" y2="-560"');
    expect(svg).not.toContain('x1="600" y1="-560" x2="600" y2="-800"');
    const unknown = await runCli(
      "render",
      "--plan",
      planPath,
      "--level",
      "missing",
      "--out",
      join(directory, "missing.svg"),
    );
    expect(unknown).toMatchObject({ status: 5, stdout: "" });
    expect(JSON.parse(unknown.stderr)).toMatchObject({
      ok: false,
      error: { type: "not_found" },
    });
    const conflict = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      join(root, "examples/reference-ground-floor-ops.json"),
      "--expected-revision",
      "0",
    );
    expect(conflict).toMatchObject({ status: 5, stdout: "" });
    expect(JSON.parse(conflict.stderr)).toMatchObject({
      ok: false,
      error: { type: "revision_conflict" },
    });
    const beforeRejectedEdit = await readFile(planPath, "utf8");
    const invalidFurniture = join(directory, "invalid-furniture.json");
    await writeFile(
      invalidFurniture,
      JSON.stringify([
        {
          kind: "object.upsert",
          level: "ground",
          entity: {
            name: "dining-table",
            label: "Table",
            center: { x: 350, y: 690 },
            width: 120,
            depth: 80,
            rotation: 0,
          },
        },
      ]),
      "utf8",
    );
    const rejected = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      invalidFurniture,
      "--expected-revision",
      "1",
    );
    expect(rejected).toMatchObject({ status: 2, stdout: "" });
    expect(JSON.parse(rejected.stderr)).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "OBJECT_WALL_COLLISION",
            location: { object: "dining-table", wall: "bedroom1-east" },
          }),
        ]),
      },
    });
    expect(await readFile(planPath, "utf8")).toBe(beforeRejectedEdit);

    const invalidAccess = join(directory, "invalid-access.json");
    await writeFile(
      invalidAccess,
      JSON.stringify([
        {
          kind: "opening.upsert",
          level: "ground",
          entity: {
            name: "bedroom-1-door",
            wall: "stair-north",
            type: "door",
            variant: "sliding",
            offset: 175,
            width: 70,
          },
        },
      ]),
      "utf8",
    );
    const disconnected = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      invalidAccess,
      "--expected-revision",
      "1",
    );
    expect(disconnected).toMatchObject({ status: 2, stdout: "" });
    expect(JSON.parse(disconnected.stderr)).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "ROOM_NOT_REACHABLE_FROM_ENTRY",
            location: { room: "bedroom-1" },
          }),
        ]),
      },
    });
    expect(await readFile(planPath, "utf8")).toBe(beforeRejectedEdit);

    const blockedDoor = join(directory, "blocked-door.json");
    const blockedBounds = { x: 400, y: 50, width: 200, height: 350 };
    await writeFile(
      blockedDoor,
      JSON.stringify([
        {
          kind: "stair.upsert",
          level: "ground",
          entity: {
            name: "stairs-up",
            run: "main-stairs",
            direction: "up",
            bounds: blockedBounds,
          },
        },
        {
          kind: "stair.upsert",
          level: "upper",
          entity: {
            name: "stairs-down",
            run: "main-stairs",
            direction: "down",
            bounds: blockedBounds,
          },
        },
        {
          kind: "void.upsert",
          level: "upper",
          entity: { name: "stairs-void", bounds: blockedBounds },
        },
      ]),
      "utf8",
    );
    const obstruction = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      blockedDoor,
      "--expected-revision",
      "1",
    );
    expect(obstruction).toMatchObject({ status: 2, stdout: "" });
    expect(JSON.parse(obstruction.stderr)).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "DOOR_STAIR_APPROACH_COLLISION",
            location: { opening: "stairs-porch-door", stair: "stairs-up" },
          }),
        ]),
      },
    });
    expect(await readFile(planPath, "utf8")).toBe(beforeRejectedEdit);
  });

  it("surveys a plan as a compact reading and leaves the file unchanged", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-survey-"));
    const planPath = join(directory, "plan.json");
    const operationsPath = join(directory, "operations.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    await writeFile(
      operationsPath,
      JSON.stringify([
        { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "south",
            a: { x: 0, y: 0 },
            b: { x: 400, y: 0 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "east",
            a: { x: 400, y: 0 },
            b: { x: 400, y: 300 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "north",
            a: { x: 400, y: 300 },
            b: { x: 0, y: 300 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "west",
            a: { x: 0, y: 300 },
            b: { x: 0, y: 0 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "room.upsert",
          level: "ground",
          entity: { name: "living", type: "living", seed: { x: 200, y: 150 } },
        },
        {
          kind: "opening.upsert",
          level: "ground",
          entity: {
            name: "entry",
            wall: "south",
            type: "door",
            variant: "single",
            offset: 150,
            width: 90,
            hinge: "left",
            swing: "in",
          },
        },
      ]),
      "utf8",
    );
    expect(
      (
        await runCli(
          "apply",
          "--plan",
          planPath,
          "--input",
          operationsPath,
          "--expected-revision",
          "0",
        )
      ).status,
    ).toBe(0);
    const before = await readFile(planPath, "utf8");
    const result = await runCli("survey", "--plan", planPath);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      type: "plan.survey",
      schemaVersion: 1,
      data: {
        revision: 1,
        valid: true,
        levels: [
          {
            name: "ground",
            faceAreaCm2: 120000,
            roomClaimAreaCm2: 120000,
            rooms: [
              {
                name: "living",
                widthCm: 400,
                depthCm: 300,
                areaCm2: 120000,
              },
            ],
            connections: [
              {
                kind: "door",
                opening: "entry",
                widthCm: 90,
                sides: [["living"], ["outside"]],
              },
            ],
          },
        ],
      },
      meta: { revision: 1 },
    });
    expect(await readFile(planPath, "utf8")).toBe(before);
    const discovered = JSON.parse((await runCli("commands")).stdout) as {
      data: { version: string; commands: string[]; operations: string[] };
    };
    const packageJson = JSON.parse(
      await readFile(join(root, "package.json"), "utf8"),
    ) as { version: string };
    expect(discovered.data.commands).toContain("survey --plan FILE");
    expect(discovered.data.version).toBe(packageJson.version);
    expect(discovered.data.operations).toEqual(
      expect.arrayContaining([
        "level.upsert",
        "level.remove",
        "wall.upsert",
        "wall.remove",
        "dimension.remove",
      ]),
    );
  });

  it("writes a missing survey plan only to stderr", async () => {
    const result = await runCli(
      "survey",
      "--plan",
      join(tmpdir(), "house-plan-survey-missing.json"),
    );
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toMatchObject({
      ok: false,
      error: { type: "invalid_input" },
    });
  });

  it("includes the proposed survey reading directly in apply --dry-run without modifying the plan file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-dry-survey-"));
    const planPath = join(directory, "plan.json");
    const operationsPath = join(directory, "operations.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    const before = await readFile(planPath, "utf8");
    await writeFile(
      operationsPath,
      JSON.stringify([
        { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "south",
            a: { x: 0, y: 0 },
            b: { x: 400, y: 0 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "east",
            a: { x: 400, y: 0 },
            b: { x: 400, y: 300 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "north",
            a: { x: 400, y: 300 },
            b: { x: 0, y: 300 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "west",
            a: { x: 0, y: 300 },
            b: { x: 0, y: 0 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "room.upsert",
          level: "ground",
          entity: { name: "living", type: "living", seed: { x: 200, y: 150 } },
        },
        {
          kind: "opening.upsert",
          level: "ground",
          entity: {
            name: "entry",
            wall: "south",
            type: "door",
            variant: "sliding",
            offset: 150,
            width: 90,
          },
        },
      ]),
      "utf8",
    );

    const dryRun = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      operationsPath,
      "--expected-revision",
      "0",
      "--dry-run",
    );

    expect(dryRun).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(dryRun.stdout)).toMatchObject({
      ok: true,
      type: "plan.dry_run",
      data: {
        plan: { revision: 1 },
        survey: {
          revision: 1,
          levels: [
            {
              name: "ground",
              faceAreaCm2: 120000,
              netFaceAreaCm2: 106400,
              rooms: [
                {
                  name: "living",
                  areaCm2: 120000,
                  netAreaCm2: 106400,
                },
              ],
            },
          ],
        },
      },
      meta: { revision: 0 },
    });

    const drySummary = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      operationsPath,
      "--expected-revision",
      "0",
      "--dry-run",
      "--summary",
      "--rooms",
      "living",
    );
    expect(drySummary).toMatchObject({ status: 0, stderr: "" });
    const drySummaryEnvelope = JSON.parse(drySummary.stdout) as {
      ok: boolean;
      type: string;
      data: Record<string, unknown>;
    };
    expect("plan" in drySummaryEnvelope.data).toBe(false);
    expect(drySummaryEnvelope.data).toMatchObject({
      revision: 1,
      valid: true,
      survey: {
        revision: 1,
        levels: [{ name: "ground", rooms: [{ name: "living" }] }],
      },
    });
    expect(await readFile(planPath, "utf8")).toBe(before);
  });

  it("supports --project/--registry on survey, report, validate, and apply, plus survey --rooms", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-project-geo-"));
    const planPath = join(directory, "plan.houseplan.json");
    const registryPath = join(directory, "registry.json");
    const operationsPath = join(directory, "ops.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    expect(
      (
        await runCli(
          "projects",
          "add",
          "--slug",
          "demo",
          "--name",
          "Demo",
          "--plan",
          planPath,
          "--registry",
          registryPath,
        )
      ).status,
    ).toBe(0);
    await writeFile(
      operationsPath,
      JSON.stringify([
        { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "south",
            a: { x: 0, y: 0 },
            b: { x: 400, y: 0 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "east",
            a: { x: 400, y: 0 },
            b: { x: 400, y: 300 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "north",
            a: { x: 400, y: 300 },
            b: { x: 0, y: 300 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "west",
            a: { x: 0, y: 300 },
            b: { x: 0, y: 0 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "room.upsert",
          level: "ground",
          entity: { name: "living", type: "living", seed: { x: 200, y: 150 } },
        },
        {
          kind: "opening.upsert",
          level: "ground",
          entity: {
            name: "entry",
            wall: "south",
            type: "door",
            variant: "sliding",
            offset: 150,
            width: 90,
          },
        },
      ]),
      "utf8",
    );

    const applied = await runCli(
      "apply",
      "--project",
      "demo",
      "--registry",
      registryPath,
      "--input",
      operationsPath,
      "--expected-revision",
      "0",
      "--summary",
    );
    expect(applied).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(applied.stdout)).toMatchObject({
      ok: true,
      type: "plan.applied",
      data: { revision: 1, valid: true },
    });

    const validated = await runCli(
      "validate",
      "--project",
      "demo",
      "--registry",
      registryPath,
    );
    expect(validated).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(validated.stdout)).toMatchObject({
      ok: true,
      type: "plan.validation",
      data: { valid: true },
    });

    const surveyed = await runCli(
      "survey",
      "--project",
      "demo",
      "--registry",
      registryPath,
      "--rooms",
      "living",
    );
    expect(surveyed).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(surveyed.stdout)).toMatchObject({
      ok: true,
      type: "plan.survey",
      data: {
        revision: 1,
        valid: true,
        levels: [{ name: "ground", rooms: [{ name: "living" }] }],
      },
    });

    const reported = await runCli(
      "report",
      "--project",
      "demo",
      "--registry",
      registryPath,
    );
    expect(reported).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(reported.stdout)).toMatchObject({
      ok: true,
      type: "plan.report",
      data: { valid: true },
    });
  });

  it("transforms a plan via CLI and exports a normalized 0,0 viewBox visualize fragment during render", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "house-plan-transform-vis-"),
    );
    const planPath = join(directory, "plan.json");
    const transformedPath = join(directory, "transformed.json");
    const pngPath = join(directory, "out.png");
    const visualizePath = join(directory, "test-plan-vis.html");
    const operationsPath = join(directory, "operations.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    await writeFile(
      operationsPath,
      JSON.stringify([
        { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "south",
            a: { x: 0, y: 0 },
            b: { x: 600, y: 0 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "east",
            a: { x: 600, y: 0 },
            b: { x: 600, y: 400 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "north",
            a: { x: 600, y: 400 },
            b: { x: 0, y: 400 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "west",
            a: { x: 0, y: 400 },
            b: { x: 0, y: 0 },
            thickness: 20,
            kind: "exterior",
          },
        },
        {
          kind: "room.upsert",
          level: "ground",
          entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
        },
        {
          kind: "opening.upsert",
          level: "ground",
          entity: {
            name: "entry",
            wall: "south",
            type: "door",
            variant: "single",
            offset: 100,
            width: 90,
            hinge: "left",
            swing: "in",
          },
        },
      ]),
      "utf8",
    );
    expect(
      (
        await runCli(
          "apply",
          "--plan",
          planPath,
          "--input",
          operationsPath,
          "--expected-revision",
          "0",
        )
      ).status,
    ).toBe(0);

    const transformed = await runCli(
      "transform",
      "--plan",
      planPath,
      "--expected-revision",
      "1",
      "--mode",
      "reflect-diagonal",
      "--out",
      transformedPath,
    );
    expect(transformed).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(transformed.stdout)).toMatchObject({
      ok: true,
      type: "plan.transformed",
      data: {
        path: transformedPath,
        survey: {
          revision: 2,
          levels: [{ bounds: { x: 0, y: 0, width: 400, height: 600 } }],
        },
      },
    });

    const rendered = await runCli(
      "render",
      "--plan",
      transformedPath,
      "--level",
      "ground",
      "--out",
      pngPath,
      "--style",
      "presentation",
      "--area-mode",
      "net",
      "--format",
      "png",
      "--width",
      "1200",
      "--visualize-out",
      visualizePath,
    );
    expect(rendered).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(rendered.stdout)).toMatchObject({
      ok: true,
      type: "plan.rendered",
      data: {
        path: pngPath,
        visualizePath,
      },
    });
    const htmlFragment = await readFile(visualizePath, "utf8");
    expect(htmlFragment).toMatch(
      /^<svg id="test-plan-vis" width="100%" viewBox="0 0 \d+ \d+"/,
    );
    expect(htmlFragment).toContain('transform="translate(');
  });
});

describe("house-plan vertical geometry CLI", () => {
  const shellOperations = (
    options: Readonly<{
      level?: Record<string, unknown>;
      south?: Record<string, unknown>;
      door?: Record<string, unknown>;
      window?: Record<string, unknown>;
    }> = {},
  ) => [
    {
      kind: "level.upsert",
      name: "ground",
      elevationCm: 0,
      order: 0,
      ...options.level,
    },
    {
      kind: "wall.upsert",
      level: "ground",
      entity: {
        name: "south",
        a: { x: 0, y: 0 },
        b: { x: 400, y: 0 },
        thickness: 20,
        kind: "exterior",
        ...options.south,
      },
    },
    {
      kind: "wall.upsert",
      level: "ground",
      entity: {
        name: "east",
        a: { x: 400, y: 0 },
        b: { x: 400, y: 300 },
        thickness: 20,
        kind: "exterior",
      },
    },
    {
      kind: "wall.upsert",
      level: "ground",
      entity: {
        name: "north",
        a: { x: 400, y: 300 },
        b: { x: 0, y: 300 },
        thickness: 20,
        kind: "exterior",
      },
    },
    {
      kind: "wall.upsert",
      level: "ground",
      entity: {
        name: "west",
        a: { x: 0, y: 300 },
        b: { x: 0, y: 0 },
        thickness: 20,
        kind: "exterior",
      },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "door",
        wall: "south",
        type: "door",
        variant: "sliding",
        offset: 50,
        width: 90,
        ...options.door,
      },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "window",
        wall: "south",
        type: "window",
        variant: "fixed",
        offset: 200,
        width: 100,
        ...options.window,
      },
    },
  ];

  it("advertises optional vertical geometry fields in house-plan schema", async () => {
    const result = await runCli("schema");

    expect(result).toMatchObject({ status: 0, stderr: "" });
    const envelope = JSON.parse(result.stdout) as {
      ok: boolean;
      data: Record<string, unknown>;
    };
    expect(envelope.ok).toBe(true);
    const serialized = JSON.stringify(envelope.data);
    expect(serialized).toContain('"wallHeightCm"');
    expect(serialized).toContain('"heightCm"');
    expect(serialized).toContain('"sillHeightCm"');
    expect(serialized).toContain('"glazed"');
  });

  it("persists authored vertical dimensions through apply and validates the plan", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-vertical-"));
    const planPath = join(directory, "plan.json");
    const operationsPath = join(directory, "operations.json");
    await writeFile(
      operationsPath,
      JSON.stringify(
        shellOperations({
          level: { wallHeightCm: 285 },
          south: { heightCm: 240 },
          door: { heightCm: 205 },
          window: { heightCm: 130, sillHeightCm: 80 },
        }),
      ),
      "utf8",
    );
    expect((await runCli("init", "--out", planPath)).status).toBe(0);

    const applied = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      operationsPath,
      "--expected-revision",
      "0",
    );

    expect(applied).toMatchObject({ status: 0, stderr: "" });
    const persisted = JSON.parse(await readFile(planPath, "utf8")) as {
      levels: Array<{ wallHeightCm?: number }>;
      storeys: Array<{
        walls: Array<{ name: string; heightCm?: number }>;
        openings: Array<{
          name: string;
          heightCm?: number;
          sillHeightCm?: number;
        }>;
      }>;
    };
    expect(persisted.levels[0]?.wallHeightCm).toBe(285);
    expect(
      persisted.storeys[0]?.walls.find((wall) => wall.name === "south")
        ?.heightCm,
    ).toBe(240);
    expect(
      persisted.storeys[0]?.openings.find((opening) => opening.name === "door"),
    ).toMatchObject({ heightCm: 205 });
    expect(
      persisted.storeys[0]?.openings.find(
        (opening) => opening.name === "window",
      ),
    ).toMatchObject({ heightCm: 130, sillHeightCm: 80 });

    const validated = await runCli("validate", "--plan", planPath);
    expect(validated).toMatchObject({ status: 0, stderr: "" });
    expect(JSON.parse(validated.stdout)).toMatchObject({
      ok: true,
      data: { valid: true },
    });
  });

  it("rejects non-grid and out-of-range vertical numeric values at schema decode without mutating the plan", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "house-plan-vertical-decode-"),
    );
    const planPath = join(directory, "plan.json");
    const operationsPath = join(directory, "operations.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    const before = await readFile(planPath, "utf8");
    const cases = [
      {
        label: "level wallHeight 0",
        operations: shellOperations({ level: { wallHeightCm: 0 } }),
      },
      {
        label: "level wallHeight non-grid",
        operations: shellOperations({ level: { wallHeightCm: 270.25 } }),
      },
      {
        label: "level wallHeight negative",
        operations: shellOperations({ level: { wallHeightCm: -10 } }),
      },
      {
        label: "wall height 0",
        operations: shellOperations({ south: { heightCm: 0 } }),
      },
      {
        label: "wall height non-grid",
        operations: shellOperations({ south: { heightCm: 240.05 } }),
      },
      {
        label: "wall height negative",
        operations: shellOperations({ south: { heightCm: -5 } }),
      },
      {
        label: "opening height 0",
        operations: shellOperations({ door: { heightCm: 0 } }),
      },
      {
        label: "opening height non-grid",
        operations: shellOperations({ door: { heightCm: 205.05 } }),
      },
      {
        label: "opening sill negative",
        operations: shellOperations({ window: { sillHeightCm: -0.1 } }),
      },
      {
        label: "opening sill non-grid",
        operations: shellOperations({ window: { sillHeightCm: 80.25 } }),
      },
    ];

    for (const testCase of cases) {
      await writeFile(
        operationsPath,
        JSON.stringify(testCase.operations),
        "utf8",
      );
      const result = await runCli(
        "apply",
        "--plan",
        planPath,
        "--input",
        operationsPath,
        "--expected-revision",
        "0",
      );

      expect(result, testCase.label).toMatchObject({ status: 2, stdout: "" });
      expect(JSON.parse(result.stderr), testCase.label).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
      expect(await readFile(planPath, "utf8"), testCase.label).toBe(before);
    }
  });

  it("rejects cross-field vertical domain violations without mutating the plan", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "house-plan-vertical-domain-"),
    );
    const planPath = join(directory, "plan.json");
    const operationsPath = join(directory, "operations.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    const before = await readFile(planPath, "utf8");
    const cases = [
      {
        label: "virtual wall heightCm",
        operations: [
          ...shellOperations(),
          {
            kind: "wall.upsert",
            level: "ground",
            entity: {
              name: "divider",
              a: { x: 100, y: 100 },
              b: { x: 200, y: 100 },
              thickness: 0,
              kind: "virtual",
              heightCm: 240,
            },
          },
        ],
        expected: {
          code: "WALL_INVALID_HEIGHT",
          location: { wall: "divider" },
        },
      },
      {
        label: "door sillHeightCm",
        operations: shellOperations({ door: { sillHeightCm: 30 } }),
        expected: {
          code: "OPENING_INVALID_VERTICAL_GEOMETRY",
          location: { opening: "door" },
        },
      },
      {
        label: "opening top above host wall",
        operations: shellOperations({
          level: { wallHeightCm: 200 },
          window: { heightCm: 150, sillHeightCm: 90 },
        }),
        expected: {
          code: "OPENING_INVALID_VERTICAL_GEOMETRY",
          location: { opening: "window", wall: "south" },
          measured: { value: 240, unit: "cm", limit: 200 },
        },
      },
    ];

    for (const testCase of cases) {
      await writeFile(
        operationsPath,
        JSON.stringify(testCase.operations),
        "utf8",
      );
      const result = await runCli(
        "apply",
        "--plan",
        planPath,
        "--input",
        operationsPath,
        "--expected-revision",
        "0",
      );

      expect(result, testCase.label).toMatchObject({ status: 2, stdout: "" });
      const envelope = JSON.parse(result.stderr) as {
        ok: boolean;
        error: { type: string; diagnostics?: readonly unknown[] };
      };
      expect(envelope, testCase.label).toMatchObject({
        ok: false,
        error: {
          type: "invalid_input",
          diagnostics: expect.arrayContaining([
            expect.objectContaining(testCase.expected),
          ]),
        },
      });
      expect(await readFile(planPath, "utf8"), testCase.label).toBe(before);
    }
  });

  it("rejects overhead doors with hinge/swing and glazed windows through apply", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "house-plan-overhead-glazed-"),
    );
    const planPath = join(directory, "plan.json");
    const operationsPath = join(directory, "operations.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    const before = await readFile(planPath, "utf8");

    const cases = [
      {
        label: "overhead hinge/swing",
        operations: [
          ...shellOperations(),
          {
            kind: "opening.upsert",
            level: "ground",
            entity: {
              name: "garage",
              wall: "south",
              type: "door",
              variant: "overhead",
              offset: 320,
              width: 60,
              hinge: "left",
              swing: "in",
            },
          },
        ],
        message: "cannot have hinge or swing",
      },
      {
        label: "window glazed flag",
        operations: shellOperations({ window: { glazed: true } }),
        message: "cannot set glazed",
      },
    ];

    for (const testCase of cases) {
      await writeFile(
        operationsPath,
        JSON.stringify(testCase.operations),
        "utf8",
      );
      const result = await runCli(
        "apply",
        "--plan",
        planPath,
        "--input",
        operationsPath,
        "--expected-revision",
        "0",
      );
      expect(result, testCase.label).toMatchObject({ status: 2, stdout: "" });
      expect(JSON.parse(result.stderr), testCase.label).toMatchObject({
        ok: false,
        error: {
          type: "invalid_input",
          message: expect.stringContaining(testCase.message),
        },
      });
      expect(await readFile(planPath, "utf8"), testCase.label).toBe(before);
    }
  });
});

describe("site set CLI", () => {
  const parseJson = (text: string): Record<string, unknown> =>
    JSON.parse(text) as Record<string, unknown>;

  it("sets orientation and location transactionally and rejects invalid input", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-site-"));
    const planPath = join(directory, "plan.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);

    const orientation = await runCli(
      "site",
      "set",
      "--plan",
      planPath,
      "--expected-revision",
      "0",
      "--top-azimuth",
      "SE",
    );
    expect(orientation).toMatchObject({ status: 0, stderr: "" });
    const orientationEnvelope = parseJson(orientation.stdout);
    expect(orientationEnvelope).toMatchObject({
      ok: true,
      type: "plan.site_updated",
      meta: { revision: 1 },
    });
    expect(parseJson(await readFile(planPath, "utf8")).site).toEqual({
      topAzimuthDeg: 135,
    });

    const location = await runCli(
      "site",
      "set",
      "--plan",
      planPath,
      "--expected-revision",
      "1",
      "--lat",
      "52.2297",
      "--lon",
      "21.0122",
      "--location",
      "Warsaw",
      "--timezone",
      "Europe/Warsaw",
    );
    expect(location).toMatchObject({ status: 0, stderr: "" });
    expect(parseJson(await readFile(planPath, "utf8")).site).toEqual({
      topAzimuthDeg: 135,
      location: {
        lat: 52.2297,
        lon: 21.0122,
        label: "Warsaw",
        timezone: "Europe/Warsaw",
      },
    });

    const invalidCases: readonly (readonly string[])[] = [
      ["--expected-revision", "2", "--top-azimuth", "NWX"],
      ["--expected-revision", "2", "--top-azimuth", "361"],
      ["--expected-revision", "2", "--lat", "52"],
      ["--expected-revision", "2", "--lat", "", "--lon", ""],
      ["--expected-revision", "2", "--lat", "   ", "--lon", "   "],
      ["--expected-revision", "2", "--lat", "52", "--lon", "  "],
      [
        "--expected-revision",
        "2",
        "--lat",
        "52",
        "--lon",
        "21",
        "--timezone",
        "Not/AZone",
      ],
      ["--expected-revision", "2"],
    ];
    for (const args of invalidCases) {
      const result = await runCli("site", "set", "--plan", planPath, ...args);
      expect(result.status, args.join(" ")).toBe(2);
      expect(result.stdout).toBe("");
      expect(JSON.parse(result.stderr)).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
    }
    const stale = await runCli(
      "site",
      "set",
      "--plan",
      planPath,
      "--expected-revision",
      "0",
      "--top-azimuth",
      "0",
    );
    expect(stale.status).toBe(5);
    expect(JSON.parse(stale.stderr)).toMatchObject({
      ok: false,
      error: { type: "revision_conflict" },
    });
    expect(parseJson(await readFile(planPath, "utf8")).site).toEqual({
      topAzimuthDeg: 135,
      location: {
        lat: 52.2297,
        lon: 21.0122,
        label: "Warsaw",
        timezone: "Europe/Warsaw",
      },
    });
  });

  it("accepts site operations through apply and exposes them in commands and schema", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-site-apply-"));
    const planPath = join(directory, "plan.json");
    const opsPath = join(directory, "ops.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    await writeFile(
      opsPath,
      JSON.stringify([
        { kind: "site.orientation.set", topAzimuthDeg: 270 },
        {
          kind: "site.location.set",
          lat: 40.7128,
          lon: -74.006,
          label: "New York",
          timezone: "America/New_York",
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
      "0",
    );
    expect(applied).toMatchObject({ status: 0, stderr: "" });
    expect(parseJson(await readFile(planPath, "utf8")).site).toEqual({
      topAzimuthDeg: 270,
      location: {
        lat: 40.7128,
        lon: -74.006,
        label: "New York",
        timezone: "America/New_York",
      },
    });

    const commands = await runCli("commands");
    expect(commands.status).toBe(0);
    expect(commands.stdout).toContain("site set --plan FILE");

    const schema = await runCli("schema");
    expect(schema.status).toBe(0);
    expect(schema.stdout).toContain("site.orientation.set");
    expect(schema.stdout).toContain("site.location.set");
  });
});

describe("CLI arbitrary furniture rotation", () => {
  const roomOps = (objects: readonly Record<string, unknown>[]) => [
    { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
    {
      kind: "wall.upsert",
      level: "ground",
      entity: {
        name: "south",
        a: { x: 0, y: 0 },
        b: { x: 600, y: 0 },
        thickness: 20,
        kind: "exterior",
      },
    },
    {
      kind: "wall.upsert",
      level: "ground",
      entity: {
        name: "east",
        a: { x: 600, y: 0 },
        b: { x: 600, y: 400 },
        thickness: 20,
        kind: "exterior",
      },
    },
    {
      kind: "wall.upsert",
      level: "ground",
      entity: {
        name: "north",
        a: { x: 600, y: 400 },
        b: { x: 0, y: 400 },
        thickness: 20,
        kind: "exterior",
      },
    },
    {
      kind: "wall.upsert",
      level: "ground",
      entity: {
        name: "west",
        a: { x: 0, y: 400 },
        b: { x: 0, y: 0 },
        thickness: 20,
        kind: "exterior",
      },
    },
    {
      kind: "room.upsert",
      level: "ground",
      entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "entry",
        wall: "south",
        type: "door",
        variant: "single",
        offset: 450,
        width: 90,
        hinge: "left",
        swing: "in",
      },
    },
    ...objects.map((object) => ({
      kind: "object.upsert",
      level: "ground",
      entity: object,
    })),
  ];

  it("applies and persists arbitrary rotations 45 and 22.5", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-angles-"));
    const planPath = join(directory, "plan.json");
    const opsPath = join(directory, "ops.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    await writeFile(
      opsPath,
      JSON.stringify(
        roomOps([
          {
            name: "armchair",
            label: "Armchair",
            center: { x: 200, y: 200 },
            width: 90,
            depth: 90,
            rotation: 45,
          },
          {
            name: "bench",
            label: "Bench",
            center: { x: 400, y: 200 },
            width: 160,
            depth: 45,
            rotation: 22.5,
          },
        ]),
      ),
      "utf8",
    );
    const applied = await runCli(
      "apply",
      "--plan",
      planPath,
      "--input",
      opsPath,
      "--expected-revision",
      "0",
      "--summary",
    );
    expect(applied).toMatchObject({ status: 0, stderr: "" });
    const stored = JSON.parse(await readFile(planPath, "utf8")) as {
      storeys: readonly {
        objects: readonly { name: string; rotation: number }[];
      }[];
    };
    expect(
      stored.storeys[0]?.objects.map((object) => [
        object.name,
        object.rotation,
      ]),
    ).toEqual([
      ["armchair", 45],
      ["bench", 22.5],
    ]);
  });

  it("rejects negative, out-of-range and sub-grid rotations with exit 2", async () => {
    for (const rotation of [-45, 360, 45.25]) {
      const directory = await mkdtemp(join(tmpdir(), "house-plan-bad-angle-"));
      const planPath = join(directory, "plan.json");
      const opsPath = join(directory, "ops.json");
      expect((await runCli("init", "--out", planPath)).status).toBe(0);
      await writeFile(
        opsPath,
        JSON.stringify(
          roomOps([
            {
              name: "armchair",
              label: "Armchair",
              center: { x: 200, y: 200 },
              width: 90,
              depth: 90,
              rotation,
            },
          ]),
        ),
        "utf8",
      );
      const result = await runCli(
        "apply",
        "--plan",
        planPath,
        "--input",
        opsPath,
        "--expected-revision",
        "0",
      );
      expect(result, `rotation=${rotation}`).toMatchObject({
        status: 2,
        stdout: "",
      });
      expect(JSON.parse(result.stderr), `rotation=${rotation}`).toMatchObject({
        ok: false,
        error: { type: "invalid_input" },
      });
      expect(
        JSON.parse(await readFile(planPath, "utf8")),
        `rotation=${rotation}`,
      ).toMatchObject({ revision: 0 });
    }
  });

  it("emits a numeric rotation range without a cardinal enum in house-plan schema", async () => {
    const result = await runCli("schema");
    expect(result).toMatchObject({ status: 0, stderr: "" });
    const envelope = JSON.parse(result.stdout) as {
      data: {
        $defs: {
          HousePlanApplyOperationList: {
            items: {
              anyOf: readonly {
                properties: {
                  kind: { enum: readonly string[] };
                  entity?: {
                    properties: Record<string, Record<string, unknown>>;
                  };
                };
              }[];
            };
          };
        };
      };
    };
    const objectVariants =
      envelope.data.$defs.HousePlanApplyOperationList.items.anyOf.filter(
        (variant) => variant.properties.kind.enum.includes("object.upsert"),
      );
    expect(objectVariants.length).toBeGreaterThan(0);
    for (const variant of objectVariants) {
      const rotation = variant.properties.entity?.properties.rotation;
      expect(rotation).toMatchObject({
        type: "number",
        minimum: 0,
        exclusiveMaximum: 360,
      });
      expect(rotation).not.toHaveProperty("enum");
    }
  });

  it("transforms rotation 45 to 315 with transform --mode rotate-90", async () => {
    const directory = await mkdtemp(join(tmpdir(), "house-plan-angle-xf-"));
    const planPath = join(directory, "plan.json");
    const opsPath = join(directory, "ops.json");
    const transformedPath = join(directory, "transformed.json");
    expect((await runCli("init", "--out", planPath)).status).toBe(0);
    await writeFile(
      opsPath,
      JSON.stringify(
        roomOps([
          {
            name: "armchair",
            label: "Armchair",
            center: { x: 300, y: 200 },
            width: 90,
            depth: 90,
            rotation: 45,
          },
        ]),
      ),
      "utf8",
    );
    expect(
      (
        await runCli(
          "apply",
          "--plan",
          planPath,
          "--input",
          opsPath,
          "--expected-revision",
          "0",
        )
      ).status,
    ).toBe(0);
    const transformed = await runCli(
      "transform",
      "--plan",
      planPath,
      "--expected-revision",
      "1",
      "--mode",
      "rotate-90",
      "--out",
      transformedPath,
    );
    expect(transformed).toMatchObject({ status: 0, stderr: "" });
    const stored = JSON.parse(await readFile(transformedPath, "utf8")) as {
      storeys: readonly { objects: readonly { rotation: number }[] }[];
    };
    expect(stored.storeys[0]?.objects[0]?.rotation).toBe(315);
  });
});
