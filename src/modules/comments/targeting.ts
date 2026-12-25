import * as Option from "effect/Option";
import {
  type Bounds,
  boundsOverlap,
  type HousePlan,
  PlanObject,
  type ResolvedRoom,
  resolvePlan,
  SiteFeature,
  type Storey,
  WallSegment,
} from "../plan/index.js";
import type {
  CommentEntityKind,
  CommentTarget,
  CommentThread,
  EntityHit,
  ResolvedElement,
  ResolvedTarget,
  ResolvedThread,
  TargetElement,
} from "./model.js";

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

class StoreyEntityCatalog {
  constructor(
    private readonly plan: HousePlan,
    private readonly levelId: string,
  ) {}

  get entities(): readonly EntityHit[] {
    const storeyOption = this.storey();
    if (Option.isNone(storeyOption)) return [];
    const storey = storeyOption.value;
    const resolvedStorey = resolvePlan(this.plan).storeys.find(
      (candidate) => candidate.id === storey.id,
    );
    const hits: EntityHit[] = [
      ...(resolvedStorey
        ? this.roomEntities(storey, resolvedStorey.rooms)
        : []),
      ...storey.walls.map((wall) => ({
        kind: "wall" as const,
        id: wall.id,
        name: wall.name,
        bounds: new WallSegment(wall).occupiedBounds,
      })),
      ...storey.openings.flatMap((opening) => {
        const bounds = this.openingBounds(opening, storey);
        return Option.isSome(bounds)
          ? [
              {
                kind: "opening" as const,
                id: opening.id,
                name: opening.name,
                bounds: bounds.value,
              },
            ]
          : [];
      }),
      ...storey.objects.map((object) => ({
        kind: "object" as const,
        id: object.id,
        name: object.name,
        bounds: new PlanObject(object).bounds,
      })),
      ...storey.stairs.map((stair) => ({
        kind: "stair" as const,
        id: stair.id,
        name: stair.name,
        bounds: stair.bounds,
      })),
      ...storey.voids.map((voidItem) => ({
        kind: "void" as const,
        id: voidItem.id,
        name: voidItem.name,
        bounds: voidItem.bounds,
      })),
      ...(storey.sites ?? []).flatMap((site) => {
        const bounds = new SiteFeature(site).bounds;
        return bounds
          ? [{ kind: "site" as const, id: site.id, name: site.name, bounds }]
          : [];
      }),
    ];
    return hits.toSorted(
      (left, right) =>
        compareText(left.kind, right.kind) || compareText(left.id, right.id),
    );
  }

  intersecting(bounds: Bounds): readonly EntityHit[] {
    return this.entities.filter((entity) =>
      boundsOverlap(entity.bounds, bounds),
    );
  }

  boundsOf(kind: CommentEntityKind, id: string): Option.Option<Bounds> {
    return Option.fromNullable(
      this.entities.find((entity) => entity.kind === kind && entity.id === id)
        ?.bounds,
    );
  }

  private storey(): Option.Option<Storey> {
    const level = this.plan.levels.find(
      (candidate) => candidate.id === this.levelId,
    );
    if (!level) return Option.none();
    return Option.fromNullable(
      this.plan.storeys.find((storey) => storey.levelId === level.id),
    );
  }

  private roomEntities(
    storey: Storey,
    rooms: readonly ResolvedRoom[],
  ): readonly EntityHit[] {
    return rooms
      .filter((room) =>
        storey.rooms.some((candidate) => candidate.id === room.id),
      )
      .map((room) => ({
        kind: "room" as const,
        id: room.id,
        name: room.name,
        bounds: room.bounds,
      }));
  }

  private openingBounds(
    opening: Storey["openings"][number],
    storey: Storey,
  ): Option.Option<Bounds> {
    const host = storey.walls.find((wall) => wall.name === opening.wall);
    if (!host) return Option.none();
    const wall = new WallSegment(host);
    const { start, end } = wall.openingEndpoints(opening);
    const half = Math.max(host.thickness / 2, 1);
    const x = Math.min(start.x, end.x) - half;
    const y = Math.min(start.y, end.y) - half;
    return Option.some({
      x,
      y,
      width: Math.abs(start.x - end.x) + 2 * half,
      height: Math.abs(start.y - end.y) + 2 * half,
    });
  }
}

class CommentTargetResolution {
  constructor(private readonly plan: HousePlan) {}

  entitiesOn(levelId: string): readonly EntityHit[] {
    return new StoreyEntityCatalog(this.plan, levelId).entities;
  }

  entitiesIntersecting(levelId: string, bounds: Bounds): readonly EntityHit[] {
    return new StoreyEntityCatalog(this.plan, levelId).intersecting(bounds);
  }

  boundsOf(
    levelId: string,
    kind: CommentEntityKind,
    id: string,
  ): Option.Option<Bounds> {
    return new StoreyEntityCatalog(this.plan, levelId).boundsOf(kind, id);
  }

  resolveTarget(target: CommentTarget): ResolvedTarget {
    if (target.kind === "plan") return target;
    const storey = this.storeyForLevel(target.levelId);
    if (target.kind === "element")
      return {
        kind: "element",
        levelId: target.levelId,
        element: this.resolveElement(storey, target.element),
      };
    return {
      kind: "area",
      levelId: target.levelId,
      boundsCm: target.boundsCm,
      elements: target.elements.map((element) =>
        this.resolveElement(storey, element),
      ),
      currentElements: this.entitiesIntersecting(
        target.levelId,
        target.boundsCm,
      ),
    };
  }

  resolveThread(thread: CommentThread): ResolvedThread {
    return { ...thread, target: this.resolveTarget(thread.target) };
  }

  resolveThreads(threads: readonly CommentThread[]): readonly ResolvedThread[] {
    return threads.map((thread) => this.resolveThread(thread));
  }

  entityIndex(): Readonly<Record<string, readonly EntityHit[]>> {
    const index: Record<string, readonly EntityHit[]> = {};
    for (const level of this.plan.levels)
      index[level.id] = this.entitiesOn(level.id);
    return index;
  }

  private storeyForLevel(levelId: string): Option.Option<Storey> {
    const level = this.plan.levels.find(
      (candidate) => candidate.id === levelId,
    );
    if (!level) return Option.none();
    return Option.fromNullable(
      this.plan.storeys.find((storey) => storey.levelId === level.id),
    );
  }

  private entityName(
    storey: Storey,
    kind: CommentEntityKind,
    id: string,
  ): Option.Option<string> {
    const values = this.storeyValues(storey, kind);
    return Option.fromNullable(values.find((value) => value.id === id)?.name);
  }

  private storeyValues(
    storey: Storey,
    kind: CommentEntityKind,
  ): readonly { id: string; name: string }[] {
    switch (kind) {
      case "room":
        return storey.rooms;
      case "wall":
        return storey.walls;
      case "opening":
        return storey.openings;
      case "object":
        return storey.objects;
      case "stair":
        return storey.stairs;
      case "void":
        return storey.voids;
      case "site":
        return storey.sites ?? [];
    }
  }

  private resolveElement(
    storey: Option.Option<Storey>,
    element: TargetElement,
  ): ResolvedElement {
    const currentName = Option.isSome(storey)
      ? this.entityName(storey.value, element.kind, element.id)
      : Option.none<string>();
    return {
      ...element,
      currentName: Option.getOrNull(currentName),
      orphaned: Option.isNone(currentName),
    };
  }
}

/** All addressable plan entities on one storey, with their plan-space bounds. */
export const collectStoreyEntities = (
  plan: HousePlan,
  levelId: string,
): readonly EntityHit[] =>
  new CommentTargetResolution(plan).entitiesOn(levelId);

export const entitiesIntersecting = (
  plan: HousePlan,
  levelId: string,
  bounds: Bounds,
): readonly EntityHit[] =>
  new CommentTargetResolution(plan).entitiesIntersecting(levelId, bounds);

export const entityBounds = (
  plan: HousePlan,
  levelId: string,
  kind: CommentEntityKind,
  id: string,
): Option.Option<Bounds> =>
  new CommentTargetResolution(plan).boundsOf(levelId, kind, id);

export const resolveTarget = (
  plan: HousePlan,
  target: CommentTarget,
): ResolvedTarget => new CommentTargetResolution(plan).resolveTarget(target);

export const resolveThread = (
  plan: HousePlan,
  thread: CommentThread,
): ResolvedThread => new CommentTargetResolution(plan).resolveThread(thread);

export const resolveThreads = (
  plan: HousePlan,
  threads: readonly CommentThread[],
): readonly ResolvedThread[] =>
  new CommentTargetResolution(plan).resolveThreads(threads);

/**
 * Deterministic browser-side entity index embedded in the HTML viewer so
 * offline `file://` area selection yields the same intersecting IDs.
 */
export const buildEntityIndex = (
  plan: HousePlan,
): Readonly<Record<string, readonly EntityHit[]>> =>
  new CommentTargetResolution(plan).entityIndex();
