import { Command, Options } from "@effect/cli";
import { Effect, Either, Option } from "effect";
import type { VersionSummaryField } from "../modules/versions/index.js";
import { CommandError, fail } from "./errors.js";
import { revisionFlag } from "./flags.js";
import { writeSuccess } from "./io.js";
import {
  commandErrorFromVersions,
  loadVersions,
  versionsEffect,
} from "./modules.js";
import { projectSourceOptions, resolveProjectSource } from "./sources.js";

const versionsSaveHandler = Effect.fn("Versions.save")(function* ({
  plan,
  comments,
  project,
  registry,
  label,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly label: Option.Option<string>;
}) {
  const source = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const versionsApi = yield* loadVersions();
  const result = yield* versionsEffect(() =>
    versionsApi.saveVersionOnDisk(source.paths, {
      ...(Option.isSome(label) ? { label: label.value } : {}),
    }),
  );
  yield* writeSuccess("versions.saved", result, result.manifest.planRevision);
});

const versionsListHandler = Effect.fn("Versions.list")(function* ({
  plan,
  comments,
  project,
  registry,
  limit,
  fields,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly limit: Option.Option<number>;
  readonly fields: Option.Option<string>;
}) {
  const source = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const versionsApi = yield* loadVersions();
  let selectedFields: readonly VersionSummaryField[] | undefined;
  if (Option.isSome(fields)) {
    const parsed = versionsApi.parseVersionSummaryFields(fields.value);
    if (Either.isLeft(parsed))
      return yield* fail(commandErrorFromVersions(parsed.left));
    selectedFields = parsed.right;
  }
  const result = yield* versionsEffect(() =>
    versionsApi.listVersionsView(source.paths, {
      ...(Option.isSome(limit) ? { limit: limit.value } : {}),
      ...(selectedFields !== undefined ? { fields: selectedFields } : {}),
    }),
  );
  yield* writeSuccess("versions.list", result);
});

const versionsShowHandler = Effect.fn("Versions.show")(function* ({
  plan,
  comments,
  project,
  registry,
  version,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly version: string;
}) {
  const source = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const versionsApi = yield* loadVersions();
  const result = yield* versionsEffect(() =>
    versionsApi.showVersionOnDisk(source.paths, version),
  );
  yield* writeSuccess("versions.show", result);
});

const versionsRevertHandler = Effect.fn("Versions.revert")(function* ({
  plan,
  comments,
  project,
  registry,
  version,
  expectedRevision,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly version: string;
  readonly expectedRevision: Option.Option<number>;
}) {
  if (Option.isNone(expectedRevision)) {
    return yield* fail(
      new CommandError({
        type: "invalid_input",
        message: "versions revert requires --expected-revision",
        hint: "Pass the current live plan revision; a stale value returns revision_conflict and writes nothing.",
        exit: 2,
      }),
    );
  }
  const source = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const versionsApi = yield* loadVersions();
  const result = yield* versionsEffect(() =>
    versionsApi.revertVersionOnDisk(source.paths, {
      versionId: version,
      expectedRevision: expectedRevision.value,
    }),
  );
  yield* writeSuccess("versions.reverted", result, result.toRevision);
});

const versionsSaveCommand = Command.make(
  "save",
  {
    ...projectSourceOptions,
    label: Options.text("label").pipe(Options.optional),
  },
  versionsSaveHandler,
).pipe(
  Command.withDescription(
    'Save an immutable version snapshot under <versionsDir>/<versionId>/ (plan copy, comments sidecar copy or empty sidecar, and a checksummed manifest.json) without changing live plan or sidecar bytes/revision. Use --project SLUG [--registry FILE] or --plan FILE [--comments FILE].\n\nExamples:\n  house-plan versions save --plan plan.houseplan.json --label "Before kitchen"\n  house-plan versions save --project dom --registry registry.json --label "Review baseline"',
  ),
);

const versionsListCommand = Command.make(
  "list",
  {
    ...projectSourceOptions,
    limit: Options.integer("limit").pipe(Options.optional),
    fields: Options.text("fields").pipe(Options.optional),
  },
  versionsListHandler,
).pipe(
  Command.withDescription(
    "List saved version summaries newest first. Use --limit N for bounded retrieval and --fields id,label,createdAt,planRevision for projection. Use --project SLUG [--registry FILE] or --plan FILE [--comments FILE].\n\nExamples:\n  house-plan versions list --plan plan.houseplan.json\n  house-plan versions list --project dom --registry registry.json --limit 5 --fields id,label,planRevision",
  ),
);

const versionsShowCommand = Command.make(
  "show",
  {
    ...projectSourceOptions,
    version: Options.text("version"),
  },
  versionsShowHandler,
).pipe(
  Command.withDescription(
    "Show one saved version's manifest and snapshot path; unknown version ids return not_found (exit 5). Use --project SLUG [--registry FILE] or --plan FILE [--comments FILE].\n\nExamples:\n  house-plan versions show --plan plan.houseplan.json --version VERSION_ID",
  ),
);

const versionsRevertCommand = Command.make(
  "revert",
  {
    ...projectSourceOptions,
    version: Options.text("version"),
    expectedRevision: revisionFlag,
  },
  versionsRevertHandler,
).pipe(
  Command.withDescription(
    "Explicitly restore a saved version's plan content as a new forward revision (current + 1) through the atomic plan write. Verifies snapshot checksums and plan validation, refuses stale --expected-revision (revision_conflict, exit 5) and pending/approved proposals (invalid_input, exit 2) without writing, keeps the live comments sidecar/threads/events byte-for-byte untouched, and writes a version.reverted audit note under <versionsDir>/reverts/.\n\nExamples:\n  house-plan versions revert --plan plan.houseplan.json --version VERSION_ID --expected-revision 3",
  ),
);

export const versionsCommand = Command.make("versions").pipe(
  Command.withDescription(
    "Save, list, show and explicitly revert immutable project version snapshots. Snapshots live under <versionsDir>/<versionId>/ (default <plan>.versions) with manifest.json, plan.houseplan.json and comments.json; reverts restore plan content as current revision + 1 and record a version.reverted audit note in the version store without touching the comments sidecar.",
  ),
  Command.withSubcommands([
    versionsSaveCommand,
    versionsListCommand,
    versionsShowCommand,
    versionsRevertCommand,
  ]),
);
