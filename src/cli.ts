/**
 * `house-plan` command-line process.
 *
 * The CLI surface is built with `@effect/cli`. Each command is an
 * `Effect.gen` program with strongly typed errors; argument parsing,
 * help, JSON Schema output, and exit-code mapping are typed at the
 * boundary. Domain operations live in `src/modules/*` as pure FP
 * functions; Effect enters only here at the entry point.
 */
import { Command, HelpDoc, ValidationError } from "@effect/cli";
import { layer as nodeFileSystemLayer } from "@effect/platform-node/NodeFileSystem";
import { layer as nodePathLayer } from "@effect/platform-node/NodePath";
import { layer as nodeTerminalLayer } from "@effect/platform-node/NodeTerminal";
import { Console, Effect, Layer, Option, pipe } from "effect";
import * as Cause from "effect/Cause";
import { commentsCommand } from "./cli/comments-commands.js";
import { CommandError } from "./cli/errors.js";
import { furnitureCommand } from "./cli/furniture-commands.js";
import { writeFailureAndExit } from "./cli/io.js";
import {
  applyCommand,
  commandsCommand,
  initCommand,
  reportCommand,
  schemaCommand,
  surveyCommand,
  transformCommand,
  validateCommand,
} from "./cli/plan-commands.js";
import { projectsCommand } from "./cli/projects-commands.js";
import { renderCommand } from "./cli/render-commands.js";
import { siteCommand } from "./cli/site-commands.js";
import { cliVersion } from "./cli/version.js";
import { versionsCommand } from "./cli/versions-commands.js";
import { agentSkillManual } from "./cli-manual.js";

const housePlanCommand = Command.make("house-plan").pipe(
  Command.withDescription(
    "Deterministic 2D house-plan geometry and validation CLI for LLM agents. Agent? Run: house-plan --skill",
  ),
  Command.withSubcommands([
    initCommand,
    applyCommand,
    furnitureCommand,
    transformCommand,
    siteCommand,
    validateCommand,
    renderCommand,
    commentsCommand,
    projectsCommand,
    versionsCommand,
    reportCommand,
    surveyCommand,
    commandsCommand,
    schemaCommand,
  ]),
);

const cli = Command.run(housePlanCommand, {
  name: "house-plan",
  version: cliVersion,
});

const rawArgs = process.argv.slice(2);
const isRootHelp =
  rawArgs.length === 0 ||
  (rawArgs.length === 1 && (rawArgs[0] === "--help" || rawArgs[0] === "-h"));

if (rawArgs.length === 1 && rawArgs[0] === "--skill") {
  process.stdout.write(agentSkillManual);
} else {
  const cliProgram = Console.consoleWith((console) =>
    pipe(
      cli([
        process.argv[0] ?? "node",
        process.argv[1] ?? "house-plan",
        ...rawArgs,
      ]),
      // @effect/cli prints ValidationError prose before failing. The adapter owns
      // stderr so every failure is emitted exactly once as a JSON envelope.
      Console.withConsole({ ...console, error: () => Effect.void }),
      Effect.tap(() =>
        isRootHelp
          ? Effect.sync(() => {
              process.stdout.write("\nAgent? Run: house-plan --skill\n");
            })
          : Effect.void,
      ),
      Effect.catchAllCause((cause) =>
        Option.match(Cause.failureOption(cause), {
          onSome: (error) =>
            error instanceof CommandError
              ? writeFailureAndExit(error)
              : writeFailureAndExit(
                  new CommandError({
                    type: "invalid_input",
                    message: ValidationError.isValidationError(error)
                      ? HelpDoc.toAnsiText(error.error).trim()
                      : String(error),
                    hint: "Run house-plan --help for valid arguments and flags.",
                    exit: 2,
                  }),
                ),
          onNone: () =>
            writeFailureAndExit(
              new CommandError({
                type: "internal",
                message: String(cause),
                hint: "Report this unexpected failure.",
                exit: 1,
                cause,
              }),
            ),
        }),
      ),
    ),
  );

  const mainLayer = Layer.mergeAll(
    nodeFileSystemLayer,
    nodeTerminalLayer,
    nodePathLayer,
  );

  Effect.runPromise(cliProgram.pipe(Effect.provide(mainLayer)));
}
