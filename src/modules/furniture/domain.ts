import * as Data from "effect/Data";
import * as Either from "effect/Either";
import * as Schema from "effect/Schema";
import type { Operation } from "../plan/index.js";
import type { PresetObjectOperation } from "../plan/schema.js";
import { builtInPresets } from "./built-ins.js";
import {
  CatalogDocument,
  type PresetDefinition,
  type ResolvedPreset,
} from "./schema.js";

export class FurnitureError extends Data.TaggedError("FurnitureError")<{
  readonly type:
    | "invalid_input"
    | "not_found"
    | "revision_conflict"
    | "internal";
  readonly message: string;
  readonly hint: string;
  readonly cause?: unknown;
}> {}

const invalidCatalog = (
  message: string,
  hint = "Check preset definitions and available IDs with house-plan furniture list.",
) =>
  new FurnitureError({
    type: "invalid_input",
    message,
    hint,
  });

const presetFields = [
  "id",
  "extends",
  "kind",
  "label",
  "width",
  "depth",
  "height",
  "clearance",
  "ergonomics",
  "source",
] as const;
type PresetField = (typeof presetFields)[number];

const isPresetField = (field: string): field is PresetField =>
  presetFields.some((candidate) => candidate === field);

class PresetInheritance {
  private readonly resolved = new Map(
    builtInPresets.map((preset) => [preset.id, preset]),
  );

  constructor(
    private readonly definitions: ReadonlyMap<string, PresetDefinition>,
  ) {}

  resolveAll(): Either.Either<
    ReadonlyMap<string, ResolvedPreset>,
    FurnitureError
  > {
    for (const id of this.definitions.keys()) {
      const result = this.resolveChain(id);
      if (Either.isLeft(result)) return Either.left(result.left);
    }
    return Either.right(this.resolved);
  }

  private resolveChain(id: string): Either.Either<void, FurnitureError> {
    const chain = new Map<string, PresetDefinition>();
    let parentId = id;
    let parent = this.resolved.get(parentId);
    while (!parent) {
      if (chain.has(parentId)) {
        const path = [...chain.keys(), parentId].join(" -> ");
        return Either.left(invalidCatalog(`Preset inheritance cycle: ${path}`));
      }
      const definition = this.definitions.get(parentId);
      if (!definition)
        return Either.left(
          invalidCatalog(`Preset '${id}' extends unknown preset '${parentId}'`),
        );
      chain.set(parentId, definition);
      if (definition.extends === undefined) break;
      parentId = definition.extends;
      parent = this.resolved.get(parentId);
    }
    for (const definition of Array.from(chain.values()).reverse()) {
      const result = this.inherit(definition, parent);
      if (Either.isLeft(result)) return Either.left(result.left);
      parent = result.right;
      this.resolved.set(parent.id, parent);
    }
    return Either.right(undefined);
  }

  private inherit(
    definition: PresetDefinition,
    parent: ResolvedPreset | undefined,
  ): Either.Either<ResolvedPreset, FurnitureError> {
    const { id } = definition;
    const width = definition.width ?? parent?.width;
    const depth = definition.depth ?? parent?.depth;
    const height = definition.height ?? parent?.height;
    if (width === undefined || depth === undefined || height === undefined) {
      const standaloneMissingHeight =
        definition.extends === undefined && height === undefined;
      if (standaloneMissingHeight)
        return Either.left(
          invalidCatalog(
            `Preset '${id}' requires width, depth and height`,
            `Add a positive, 0.1 cm grid-aligned height (cm) to preset '${id}' in furniture.json, then retry.`,
          ),
        );
      return Either.left(
        invalidCatalog(`Preset '${id}' requires width, depth and height`),
      );
    }

    const kind = definition.kind ?? parent?.kind;
    const clearance = definition.clearance ?? parent?.clearance;
    const ergonomics = definition.ergonomics ?? parent?.ergonomics;
    return Either.right({
      ...definition,
      width,
      depth,
      height,
      label: definition.label ?? parent?.label ?? id,
      ...(kind === undefined ? {} : { kind }),
      ...(clearance === undefined ? {} : { clearance }),
      ...(ergonomics === undefined ? {} : { ergonomics }),
      source: "custom",
    });
  }
}

export class FurnitureCatalog {
  private constructor(
    private readonly document: CatalogDocument,
    private readonly resolved: ReadonlyMap<string, ResolvedPreset>,
  ) {}

  static decode(
    input: unknown,
  ): Either.Either<FurnitureCatalog, FurnitureError> {
    const parsed = Schema.decodeUnknownEither(CatalogDocument)(input, {
      onExcessProperty: "error",
    });
    if (Either.isLeft(parsed))
      return Either.left(
        invalidCatalog(`Invalid furniture catalog: ${parsed.left}`),
      );

    const definitions = new Map<string, PresetDefinition>();
    const builtInIds = new Set(builtInPresets.map(({ id }) => id));
    for (const definition of parsed.right.presets) {
      if (definitions.has(definition.id) || builtInIds.has(definition.id))
        return Either.left(
          invalidCatalog(`Duplicate preset ID '${definition.id}'`),
        );
      definitions.set(definition.id, definition);
    }
    return Either.map(
      new PresetInheritance(definitions).resolveAll(),
      (resolved) => new FurnitureCatalog(parsed.right, resolved),
    );
  }

  toDocument(): CatalogDocument {
    return this.document;
  }

  show(id: string): Either.Either<ResolvedPreset, FurnitureError> {
    const preset = this.resolved.get(id);
    return preset
      ? Either.right(preset)
      : Either.left(
          new FurnitureError({
            type: "not_found",
            message: `Unknown furniture preset '${id}'`,
            hint: "Use house-plan furniture list to find an available preset.",
          }),
        );
  }

  add(
    definition: PresetDefinition,
  ): Either.Either<FurnitureCatalog, FurnitureError> {
    return FurnitureCatalog.decode({
      ...this.document,
      presets: [...this.document.presets, definition],
    });
  }

  remove(id: string): Either.Either<FurnitureCatalog, FurnitureError> {
    return Either.flatMap(this.show(id), (preset) => {
      if (preset.source === "built-in")
        return Either.left(
          invalidCatalog(`Cannot remove built-in preset '${id}'`),
        );
      const dependent = this.document.presets.find(
        (candidate) => candidate.extends === id,
      );
      if (dependent)
        return Either.left(
          invalidCatalog(
            `Cannot remove preset '${id}' while '${dependent.id}' extends it`,
          ),
        );
      return FurnitureCatalog.decode({
        ...this.document,
        presets: this.document.presets.filter(
          (candidate) => candidate.id !== id,
        ),
      });
    });
  }

  list(
    search: string,
    limit: number,
    fields: string,
  ): Either.Either<readonly Partial<ResolvedPreset>[], FurnitureError> {
    if (!Number.isSafeInteger(limit) || limit < 1)
      return Either.left(
        invalidCatalog("--limit must be a positive safe integer"),
      );
    const selected = fields.split(",").map((field) => field.trim());
    if (!selected.every(isPresetField))
      return Either.left(
        invalidCatalog(
          `Invalid --fields list. Choose from ${presetFields.join(", ")}`,
        ),
      );

    const query = search.trim().toLowerCase();
    const matches = [...this.resolved.values()]
      .filter((preset) =>
        [preset.id, preset.kind, preset.label].some((value) =>
          value?.toLowerCase().includes(query),
        ),
      )
      .sort((a, b) => (a.id < b.id ? -1 : Number(a.id > b.id)))
      .slice(0, limit);
    return Either.right(
      matches.map((preset) =>
        Object.fromEntries(selected.map((field) => [field, preset[field]])),
      ),
    );
  }

  materializeWithPreset(
    operation: PresetObjectOperation,
  ): Either.Either<
    Readonly<{ operation: Operation; preset: ResolvedPreset }>,
    FurnitureError
  > {
    const { preset: id, ...overrides } = operation.entity;
    const found = this.show(id);
    if (Either.isLeft(found))
      return Either.left(
        invalidCatalog(
          `Object '${overrides.name}' references unknown furniture preset '${id}'`,
        ),
      );
    const { width, depth, height, label, kind, clearance } = found.right;
    return Either.right({
      operation: {
        ...operation,
        entity: {
          width,
          depth,
          height,
          label,
          ...(kind === undefined ? {} : { kind }),
          ...(clearance === undefined ? {} : { clearance }),
          ...overrides,
        },
      },
      preset: found.right,
    });
  }

  materialize(
    operation: PresetObjectOperation,
  ): Either.Either<Operation, FurnitureError> {
    return Either.map(
      this.materializeWithPreset(operation),
      ({ operation: resolved }) => resolved,
    );
  }
}

export const allPresetFields = presetFields.join(",");
