import * as Option from "effect/Option";
import type { Bounds, HousePlan, Storey } from "../plan/index.js";
import { PlanEntityCatalog } from "../viewer/index.js";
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

export { buildEntityIndex } from "../viewer/index.js";

class CommentTargetResolution {
  constructor(private readonly plan: HousePlan) {}

  entitiesOn(levelId: string): readonly EntityHit[] {
    return new PlanEntityCatalog(this.plan, levelId).entities;
  }

  entitiesIntersecting(levelId: string, bounds: Bounds): readonly EntityHit[] {
    return new PlanEntityCatalog(this.plan, levelId).intersecting(bounds);
  }

  boundsOf(
    levelId: string,
    kind: CommentEntityKind,
    id: string,
  ): Option.Option<Bounds> {
    return new PlanEntityCatalog(this.plan, levelId).boundsOf(kind, id);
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
