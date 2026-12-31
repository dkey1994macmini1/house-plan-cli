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
import type { EntityHit, EntityKind } from "./types.js";

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

export class PlanEntityCatalog {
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
    const storeyOption = this.storey();
    const objects = new Map(
      Option.isSome(storeyOption)
        ? storeyOption.value.objects.map((object) => [
            object.id,
            new PlanObject(object),
          ])
        : [],
    );
    return this.entities.filter((entity) => {
      if (entity.kind === "object") {
        const object = Option.fromNullable(objects.get(entity.id));
        if (Option.isSome(object)) return object.value.intersectsBounds(bounds);
      }
      return boundsOverlap(entity.bounds, bounds);
    });
  }

  boundsOf(kind: EntityKind, id: string): Option.Option<Bounds> {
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

/** Deterministic browser-side entity index embedded in the HTML viewer. */
export const buildEntityIndex = (
  plan: HousePlan,
): Readonly<Record<string, readonly EntityHit[]>> => {
  const index: Record<string, readonly EntityHit[]> = {};
  for (const level of plan.levels)
    index[level.id] = new PlanEntityCatalog(plan, level.id).entities;
  return index;
};
