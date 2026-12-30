import { Options } from "@effect/cli";

export const revisionFlag = Options.integer("expected-revision").pipe(
  Options.optional,
);
export const dryRunFlag = Options.boolean("dry-run").pipe(
  Options.withDefault(false),
);
export const summaryFlag = Options.boolean("summary").pipe(
  Options.withDefault(false),
);
export const roomsFlag = Options.text("rooms").pipe(Options.optional);
export const includeStrokesFlag = Options.boolean("include-strokes").pipe(
  Options.withDefault(false),
);
export const fullFlag = Options.boolean("full").pipe(
  Options.withDefault(false),
);

export const catalogFlag = Options.text("catalog").pipe(Options.optional);

export const commentsFlag = Options.text("comments").pipe(Options.optional);
export const registryFlag = Options.text("registry").pipe(Options.optional);
export const planFlag = Options.file("plan").pipe(Options.optional);
export const projectFlag = Options.text("project").pipe(Options.optional);
