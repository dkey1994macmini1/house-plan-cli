import { Command, Options } from "@effect/cli";
import { Effect, Option } from "effect";
import {
  allPresetFields,
  loadFurnitureCatalog,
  updateFurnitureCatalog,
} from "../modules/furniture/index.js";
import type {
  ApplyOperationList,
  Operation,
  PresetObjectOperation,
} from "../modules/plan/index.js";
import { CommandError, fail } from "./errors.js";
import { catalogFlag } from "./flags.js";
import { writeSuccess } from "./io.js";
import { furnitureCommandError, furnitureEffect } from "./modules.js";

const hasFurniturePreset = (
  operation: ApplyOperationList[number],
): operation is PresetObjectOperation =>
  operation.kind === "object.upsert" && operation.entity.preset !== undefined;

type PresetErgonomicsNote = Readonly<{
  preset: string;
  guidelines: readonly string[];
}>;

export const materializeFurniture = Effect.fn("Furniture.materializeBatch")(
  function* (operations: ApplyOperationList, path: Option.Option<string>) {
    const concrete: Operation[] = [];
    const ergonomicsByPreset = new Map<string, readonly string[]>();
    let catalog: Awaited<ReturnType<typeof loadFurnitureCatalog>> | undefined;
    for (const operation of operations) {
      if (!hasFurniturePreset(operation)) {
        concrete.push(operation);
        continue;
      }
      catalog ??= yield* furnitureEffect(() =>
        loadFurnitureCatalog(Option.getOrUndefined(path)),
      );
      const resolved = yield* Effect.mapError(
        catalog.materializeWithPreset(operation),
        furnitureCommandError,
      );
      concrete.push(resolved.operation);
      if (
        resolved.preset.ergonomics &&
        resolved.preset.ergonomics.length > 0 &&
        !ergonomicsByPreset.has(resolved.preset.id)
      ) {
        ergonomicsByPreset.set(resolved.preset.id, resolved.preset.ergonomics);
      }
    }
    const ergonomics: readonly PresetErgonomicsNote[] = [
      ...ergonomicsByPreset.entries(),
    ].map(([preset, guidelines]) => ({ preset, guidelines }));
    return { operations: concrete, ergonomics };
  },
);

const furnitureListCommand = Command.make(
  "list",
  {
    catalog: catalogFlag,
    search: Options.text("search").pipe(Options.withDefault("")),
    limit: Options.integer("limit").pipe(Options.withDefault(100)),
    fields: Options.text("fields").pipe(Options.withDefault(allPresetFields)),
  },
  Effect.fn("Furniture.list")(function* ({ catalog, search, limit, fields }) {
    const loaded = yield* furnitureEffect(() =>
      loadFurnitureCatalog(Option.getOrUndefined(catalog)),
    );
    const presets = yield* Effect.mapError(
      loaded.list(search, limit, fields),
      furnitureCommandError,
    );
    yield* writeSuccess("furniture.list", { presets });
  }),
).pipe(
  Command.withDescription(
    "List resolved presets by ID. Search ID, kind and label, limit results (default 100), and project comma-separated fields.\n\nExamples:\n  house-plan furniture list --search kitchen --limit 5 --fields id,width,depth",
  ),
);

const furnitureShowCommand = Command.make(
  "show",
  { catalog: catalogFlag, id: Options.text("id") },
  Effect.fn("Furniture.show")(function* ({ catalog, id }) {
    const loaded = yield* furnitureEffect(() =>
      loadFurnitureCatalog(Option.getOrUndefined(catalog)),
    );
    const preset = yield* Effect.mapError(
      loaded.show(id),
      furnitureCommandError,
    );
    yield* writeSuccess("furniture.show", preset);
  }),
).pipe(
  Command.withDescription(
    "Show one resolved preset.\n\nExamples:\n  house-plan furniture show --id bed.140x200",
  ),
);

const furnitureAddCommand = Command.make(
  "add",
  {
    catalog: catalogFlag,
    id: Options.text("id"),
    extends: Options.text("extends").pipe(Options.optional),
    kind: Options.text("kind").pipe(Options.optional),
    label: Options.text("label").pipe(Options.optional),
    width: Options.float("width").pipe(Options.optional),
    depth: Options.float("depth").pipe(Options.optional),
    height: Options.float("height").pipe(Options.optional),
  },
  Effect.fn("Furniture.add")(function* ({
    catalog,
    id,
    extends: parent,
    kind,
    label,
    width,
    depth,
    height,
  }) {
    if (Option.isNone(parent)) {
      const missing = [
        Option.isNone(label) ? "--label" : undefined,
        Option.isNone(width) ? "--width" : undefined,
        Option.isNone(depth) ? "--depth" : undefined,
        Option.isNone(height) ? "--height" : undefined,
      ].filter((flag): flag is string => flag !== undefined);
      if (missing.length > 0) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `Standalone preset '${id}' requires ${missing.join(", ")}`,
            hint: "Supply --label, --width, --depth and --height in centimetres, or inherit omitted fields with --extends.",
            exit: 2,
          }),
        );
        return;
      }
    }
    const updated = yield* furnitureEffect(() =>
      updateFurnitureCatalog(Option.getOrUndefined(catalog), (current) =>
        current.add({
          id,
          ...(Option.isSome(parent) ? { extends: parent.value } : {}),
          ...(Option.isSome(kind) ? { kind: kind.value } : {}),
          ...(Option.isSome(label) ? { label: label.value } : {}),
          ...(Option.isSome(width) ? { width: width.value } : {}),
          ...(Option.isSome(depth) ? { depth: depth.value } : {}),
          ...(Option.isSome(height) ? { height: height.value } : {}),
        }),
      ),
    );
    const preset = yield* Effect.mapError(
      updated.show(id),
      furnitureCommandError,
    );
    yield* writeSuccess("furniture.added", preset);
  }),
).pipe(
  Command.withDescription(
    'Add a custom preset. A standalone preset (without --extends) requires --label, --width, --depth and --height in centimetres; with --extends omitted fields inherit from the parent.\n\nExamples:\n  house-plan furniture add --id guest-sofa --extends sofa --width 190.5 --height 88 --catalog furniture.json\n  house-plan furniture add --id storage-box --label "Storage box" --width 60 --depth 40 --height 40 --catalog furniture.json',
  ),
);

const furnitureRemoveCommand = Command.make(
  "remove",
  { catalog: catalogFlag, id: Options.text("id") },
  Effect.fn("Furniture.remove")(function* ({ catalog, id }) {
    yield* furnitureEffect(() =>
      updateFurnitureCatalog(Option.getOrUndefined(catalog), (current) =>
        current.remove(id),
      ),
    );
    yield* writeSuccess("furniture.removed", { id });
  }),
).pipe(
  Command.withDescription(
    "Remove a custom preset by ID. Presets with dependents and built-ins are protected.\n\nExamples:\n  house-plan furniture remove --id guest-sofa --catalog furniture.json",
  ),
);

export const furnitureCommand = Command.make("furniture").pipe(
  Command.withDescription(
    "Browse built-in and custom furniture presets. The custom catalog defaults to ~/.local/share/house-plan/furniture.json.",
  ),
  Command.withSubcommands([
    furnitureListCommand,
    furnitureShowCommand,
    furnitureAddCommand,
    furnitureRemoveCommand,
  ]),
);
