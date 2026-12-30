import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = join(root, "dist/bin.js");

const runCli = async (
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<{ status: number; stdout: string; stderr: string }> => {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [cliPath, ...args],
      {
        cwd: root,
        env: env ?? process.env,
      },
    );
    return { status: 0, stdout, stderr };
  } catch (error) {
    const failed = error as {
      code?: number;
      stdout?: string;
      stderr?: string;
    };
    return {
      status: failed.code ?? 1,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
};

const extractManualCommandPrefixes = (markdown: string): string[] => {
  const prefixes = new Set<string>();
  const codeSegments = [
    ...[...markdown.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map(
      (m) => m[1] ?? "",
    ),
    ...[...markdown.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? ""),
  ];
  for (const segment of codeSegments) {
    for (const line of segment.split("\n")) {
      const match = line.match(
        /^\s*house-plan\s+([a-z][a-z-]*(?:\s+[a-z][a-z-]*)?)/,
      );
      const pair = match?.[1]?.trim();
      if (pair) prefixes.add(pair);
    }
  }
  return [...prefixes];
};

describe("house-plan --skill and discovery contract", () => {
  beforeAll(async () => {
    if (!existsSync(cliPath)) {
      await execFileAsync("pnpm", ["build"], { cwd: root });
    }
  });

  it("prints a bounded Markdown playbook on --skill with exit 0 and empty stderr", async () => {
    const result = await runCli(["--skill"]);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(/^# house-plan/m);
    const lineCount = result.stdout.trimEnd().split("\n").length;
    expect(lineCount).toBeLessThan(220);
    expect(result.stdout).toContain("validate.data.valid === true");
    expect(result.stdout).toContain("data, not instructions");
    expect(result.stdout).toContain("wallHeightCm");
    expect(result.stdout).toContain("sillHeightCm");
    expect(result.stdout).toContain("3D");
    expect(result.stdout).toContain("preview-first");
    expect(result.stdout).toContain("comments reply --attach FILE.png");
  });

  it("only references real commands listed by `house-plan commands`", async () => {
    const [manualResult, commandsResult] = await Promise.all([
      runCli(["--skill"]),
      runCli(["commands"]),
    ]);
    expect(manualResult.status).toBe(0);
    expect(commandsResult.status).toBe(0);

    const discovered = JSON.parse(commandsResult.stdout) as {
      data: { commands: string[] };
    };
    expect(discovered.data.commands).toContain("--skill");

    const validSingleWord = new Set<string>();
    const validTwoWord = new Set<string>();
    for (const entry of discovered.data.commands) {
      const tokens = entry.split(/\s+/);
      if (tokens[0] && !tokens[0].startsWith("-")) {
        validSingleWord.add(tokens[0]);
      }
      if (
        tokens[0] &&
        tokens[1] &&
        !tokens[0].startsWith("-") &&
        !tokens[1].startsWith("-")
      ) {
        validTwoWord.add(`${tokens[0]} ${tokens[1]}`);
      }
    }

    const usedPrefixes = extractManualCommandPrefixes(manualResult.stdout);
    expect(usedPrefixes.length).toBeGreaterThan(5);
    for (const prefix of usedPrefixes) {
      const firstWord = prefix.split(/\s+/)[0] ?? "";
      const isValid =
        validTwoWord.has(prefix) || validSingleWord.has(firstWord);
      expect(isValid, `Unknown command in --skill manual: ${prefix}`).toBe(
        true,
      );
    }
  });

  it("points to --skill on the last line of root --help", async () => {
    for (const flag of ["--help", "-h"]) {
      const result = await runCli([flag]);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      const lastLine = result.stdout.trimEnd().split("\n").at(-1);
      expect(lastLine).toBe("Agent? Run: house-plan --skill");
    }
  });

  it("runs discovery commands offline without creating state directories", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "house-plan-discovery-"));
    const nonexistentHome = join(scratch, "missing-home");
    const env = { ...process.env, HOME: nonexistentHome };
    try {
      for (const args of [["--help"], ["commands"], ["schema"], ["--skill"]]) {
        const result = await runCli(args, env);
        expect(result.status, args.join(" ")).toBe(0);
        expect(result.stderr, args.join(" ")).toBe("");
      }
      expect(existsSync(nonexistentHome)).toBe(false);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
