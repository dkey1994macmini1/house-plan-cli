import * as Option from "effect/Option";
import {
  boundsOverlap,
  canonicalCentimetre,
  containsBounds,
  containsPoint,
  isGridAngle,
  isGridCentimetre,
  type OrientedRect,
  orientedRectBounds,
  orientedRectOverlapsBounds,
  orientedRectsOverlap,
  rotatePointAround,
  sameBounds,
  wallLength,
} from "./geometry.js";
import type {
  Bounds,
  ObjectBox,
  Opening,
  Point,
  SiteElement,
  Stair,
  Wall,
} from "./model.js";

export const defaultPreviewWallHeightCm = 270;
const defaultPreviewDoorHeightCm = 210;
const defaultPreviewWindowHeightCm = 120;
const defaultPreviewSillHeightCm = 90;

const isValidVerticalHeightCm = (value: number): boolean =>
  isGridCentimetre(value) && value > 0;

const isNonNegativeGridCentimetre = (value: number): boolean =>
  isGridCentimetre(value) && value >= 0;

/** Resolved opening vertical bounds, keeping authored values distinct from clamped preview defaults. */
export type OpeningVerticalBounds = Readonly<{
  sillHeightCm: number;
  heightCm: number;
  topHeightCm: number;
  authored: boolean;
  clamped: boolean;
}>;

const fitPreviewDefault = (defaultValue: number, available: number): number =>
  Number.isFinite(available) && available < defaultValue
    ? canonicalCentimetre(Math.max(0, available))
    : defaultValue;

export class OpeningVerticalGeometry {
  constructor(readonly value: Opening) {}

  /** Whether the authored opening height, when present, is a positive 0.1 cm grid value. */
  get hasValidHeightCm(): boolean {
    const { heightCm } = this.value;
    return heightCm === undefined || isValidVerticalHeightCm(heightCm);
  }
  /** Whether the authored opening sill height, when present, is a non-negative 0.1 cm grid value. */
  get hasValidSillHeightCm(): boolean {
    const { sillHeightCm } = this.value;
    return (
      sillHeightCm === undefined || isNonNegativeGridCentimetre(sillHeightCm)
    );
  }
  /** Doors start at the floor, so a door sill height is forbidden. */
  get isDoorWithSillHeightCm(): boolean {
    return this.value.type === "door" && this.value.sillHeightCm !== undefined;
  }
}

export class OpeningConfiguration {
  constructor(
    readonly value: Readonly<
      Pick<Opening, "type" | "variant" | "hinge" | "swing" | "glazed">
    >,
  ) {}

  get isDoor(): boolean {
    return this.value.type === "door";
  }
  get isHingedDoor(): boolean {
    return (
      this.isDoor &&
      this.value.variant !== "sliding" &&
      this.value.variant !== "overhead"
    );
  }
  get isSlidingDoor(): boolean {
    return this.isDoor && this.value.variant === "sliding";
  }
  get isOverheadDoor(): boolean {
    return this.isDoor && this.value.variant === "overhead";
  }
  /** Only explicit `glazed: true` on a door turns its leaves into framed glazing. */
  get isGlazedDoor(): boolean {
    return this.isDoor && this.value.glazed === true;
  }
  get hasHingeOrSwing(): boolean {
    return this.value.hinge !== undefined || this.value.swing !== undefined;
  }
  /** Hinged doors must carry both hinge and swing; every other opening must omit them. */
  get requiresHingeAndSwing(): boolean {
    return this.isHingedDoor;
  }
  get forbidsHingeAndSwing(): boolean {
    return !this.isHingedDoor;
  }
  /** Windows are inherently glazed, so an explicit `glazed` flag on any window is invalid. */
  get isWindowWithGlazedFlag(): boolean {
    return this.value.type === "window" && this.value.glazed !== undefined;
  }
}

export class LevelWallHeight {
  readonly wallHeightCm: Option.Option<number>;

  constructor(wallHeightCm: number | undefined) {
    this.wallHeightCm = Option.fromNullable(wallHeightCm);
  }

  /** Whether the level's authored wall height, when present, sits on the positive 0.1 cm grid. */
  get hasValidHeightCm(): boolean {
    return Option.match(this.wallHeightCm, {
      onNone: () => true,
      onSome: isValidVerticalHeightCm,
    });
  }
}

/** Domain object: owns wall invariants and host-coordinate behavior. */
export class WallSegment {
  constructor(readonly value: Wall) {}

  get isVirtual(): boolean {
    return this.value.kind === "virtual";
  }
  /** Virtual walls are dividers without physical height, so they cannot carry an authored height override. */
  get hasForbiddenAuthoredHeight(): boolean {
    return this.value.heightCm !== undefined && this.isVirtual;
  }
  /** Whether the authored wall height override, when present, sits on the positive 0.1 cm grid. */
  get hasValidAuthoredHeight(): boolean {
    const { heightCm } = this.value;
    return heightCm === undefined || isValidVerticalHeightCm(heightCm);
  }
  /** Authored wall override, else the storey height, else the 270 cm preview default. */
  effectiveHeightCm(levelWallHeightCm?: number): number {
    return (
      this.value.heightCm ?? levelWallHeightCm ?? defaultPreviewWallHeightCm
    );
  }
  /**
   * Resolved preview opening vertical bounds. Authored values stay exact; omitted
   * preview defaults are clamped only when a shorter host wall cannot fit them.
   */
  resolveOpeningVerticalBounds(
    opening: Opening,
    levelWallHeightCm?: number,
  ): OpeningVerticalBounds {
    const hostHeightCm = this.effectiveHeightCm(levelWallHeightCm);
    return opening.type === "door"
      ? this.doorVerticalBounds(opening, hostHeightCm)
      : this.windowVerticalBounds(opening, hostHeightCm);
  }
  /** An authored opening whose top rises above this wall's effective height, when that height is valid. */
  openingExceedsWallHeight(
    opening: Opening,
    levelWallHeightCm?: number,
  ): Option.Option<Readonly<{ topHeightCm: number; hostHeightCm: number }>> {
    const hostHeightCm = this.effectiveHeightCm(levelWallHeightCm);
    if (!isValidVerticalHeightCm(hostHeightCm)) return Option.none();
    const bounds = this.resolveOpeningVerticalBounds(
      opening,
      levelWallHeightCm,
    );
    return bounds.authored && bounds.topHeightCm > hostHeightCm
      ? Option.some({ topHeightCm: bounds.topHeightCm, hostHeightCm })
      : Option.none();
  }
  private doorVerticalBounds(
    opening: Opening,
    hostHeightCm: number,
  ): OpeningVerticalBounds {
    const heightCm =
      opening.heightCm ??
      fitPreviewDefault(defaultPreviewDoorHeightCm, hostHeightCm);
    const clamped =
      opening.heightCm === undefined && heightCm !== defaultPreviewDoorHeightCm;
    return {
      sillHeightCm: 0,
      heightCm,
      topHeightCm: heightCm,
      authored: this.hasAuthoredOpeningVerticalValue(opening),
      clamped,
    };
  }
  private windowVerticalBounds(
    opening: Opening,
    hostHeightCm: number,
  ): OpeningVerticalBounds {
    const { heightCm: authoredHeight, sillHeightCm: authoredSill } = opening;
    const heightCm =
      authoredHeight ??
      fitPreviewDefault(
        defaultPreviewWindowHeightCm,
        this.windowAvailableHeight(hostHeightCm, authoredSill),
      );
    const sillHeightCm =
      authoredSill ??
      fitPreviewDefault(defaultPreviewSillHeightCm, hostHeightCm - heightCm);
    const clamped =
      this.windowHeightClamped(authoredHeight, heightCm) ||
      this.windowSillClamped(authoredSill, sillHeightCm);
    return {
      sillHeightCm,
      heightCm,
      topHeightCm: canonicalCentimetre(sillHeightCm + heightCm),
      authored: this.hasAuthoredOpeningVerticalValue(opening),
      clamped,
    };
  }
  private hasAuthoredOpeningVerticalValue(opening: Opening): boolean {
    return opening.heightCm !== undefined || opening.sillHeightCm !== undefined;
  }
  private windowAvailableHeight(
    hostHeightCm: number,
    authoredSillHeightCm: number | undefined,
  ): number {
    return authoredSillHeightCm === undefined
      ? hostHeightCm
      : hostHeightCm - authoredSillHeightCm;
  }
  private windowHeightClamped(
    authoredHeightCm: number | undefined,
    heightCm: number,
  ): boolean {
    return (
      authoredHeightCm === undefined &&
      heightCm !== defaultPreviewWindowHeightCm
    );
  }
  private windowSillClamped(
    authoredSillHeightCm: number | undefined,
    sillHeightCm: number,
  ): boolean {
    return (
      authoredSillHeightCm === undefined &&
      sillHeightCm !== defaultPreviewSillHeightCm
    );
  }
  get physicalThicknessCm(): number {
    return this.isVirtual ? 0 : this.value.thickness;
  }
  get lengthCm(): number {
    return wallLength(this.value);
  }
  get occupiedBounds(): Bounds {
    const { a, b } = this.value;
    const thickness = this.physicalThicknessCm;
    const half = thickness / 2;
    return {
      x: Math.min(a.x, b.x) - half,
      y: Math.min(a.y, b.y) - half,
      width: Math.abs(a.x - b.x) + thickness,
      height: Math.abs(a.y - b.y) + thickness,
    };
  }
  intersects(bounds: Bounds): boolean {
    return !this.isVirtual && boundsOverlap(this.occupiedBounds, bounds);
  }
  intersectsOriented(rect: OrientedRect): boolean {
    return (
      !this.isVirtual && orientedRectOverlapsBounds(rect, this.occupiedBounds)
    );
  }
  get isOrthogonal(): boolean {
    return (
      this.value.a.x === this.value.b.x || this.value.a.y === this.value.b.y
    );
  }
  get hasValidMeasurements(): boolean {
    const { a, b, thickness } = this.value;
    return (
      [a.x, a.y, b.x, b.y, thickness].every(isGridCentimetre) &&
      (this.isVirtual ? thickness >= 0 : thickness > 0)
    );
  }
  containsOpening(opening: Opening): boolean {
    return (
      !this.isVirtual &&
      opening.offset > 0 &&
      opening.width > 0 &&
      opening.offset + opening.width < this.lengthCm
    );
  }
  overlaps(left: Opening, right: Opening): boolean {
    return (
      left.wall === this.value.name &&
      right.wall === this.value.name &&
      left.offset < right.offset + right.width &&
      right.offset < left.offset + left.width
    );
  }
  doorGeometry(
    opening: Opening,
  ):
    | Readonly<{ hinge: Point; closedLeaf: Point; openLeaf: Point }>
    | undefined {
    if (!new OpeningConfiguration(opening).isHingedDoor) return undefined;
    const { start, end } = this.openingEndpoints(opening);
    const hinge = opening.hinge === "right" ? end : start;
    const closedLeaf = opening.hinge === "right" ? start : end;
    const horizontal = this.value.a.y === this.value.b.y;
    const normalDirection = opening.swing === "out" ? -1 : 1;
    return {
      hinge,
      closedLeaf,
      openLeaf: horizontal
        ? { x: hinge.x, y: hinge.y + normalDirection * opening.width }
        : { x: hinge.x - normalDirection * opening.width, y: hinge.y },
    };
  }

  /** Clear depth equal to the doorway width on both sides of its threshold. */
  doorApproachBounds(opening: Opening): Bounds | undefined {
    if (opening.type !== "door" || !this.containsOpening(opening))
      return undefined;
    const { start, end } = this.openingEndpoints(opening);
    if (this.value.a.y === this.value.b.y)
      return {
        x: Math.min(start.x, end.x),
        y: start.y - opening.width,
        width: opening.width,
        height: opening.width * 2,
      };
    return {
      x: start.x - opening.width,
      y: Math.min(start.y, end.y),
      width: opening.width * 2,
      height: opening.width,
    };
  }
  doorSwingBounds(opening: Opening): Bounds | undefined {
    const geometry = this.doorGeometry(opening);
    if (!geometry) return undefined;
    const points = [geometry.hinge, geometry.closedLeaf, geometry.openLeaf];
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return {
      x,
      y,
      width: Math.max(...xs) - x,
      height: Math.max(...ys) - y,
    };
  }

  openingEndpoints(opening: Opening): Readonly<{ start: Point; end: Point }> {
    const horizontal = this.value.a.y === this.value.b.y;
    const direction = horizontal
      ? Math.sign(this.value.b.x - this.value.a.x)
      : Math.sign(this.value.b.y - this.value.a.y);
    const start = horizontal
      ? { x: this.value.a.x + direction * opening.offset, y: this.value.a.y }
      : { x: this.value.a.x, y: this.value.a.y + direction * opening.offset };
    return {
      start,
      end: horizontal
        ? { x: start.x + direction * opening.width, y: start.y }
        : { x: start.x, y: start.y + direction * opening.width },
    };
  }
}

/** Domain object: owns object bounds and collision behavior. */
export class PlanObject {
  constructor(readonly value: ObjectBox) {}

  get hasValidRotation(): boolean {
    return isGridAngle(this.value.rotation);
  }
  get orientedFootprint(): OrientedRect {
    return {
      center: this.value.center,
      width: this.value.width,
      height: this.value.depth,
      rotationDeg: this.value.rotation,
    };
  }
  get bounds(): Bounds {
    return orientedRectBounds(this.orientedFootprint);
  }
  get hasValidBounds(): boolean {
    const { center, width, depth } = this.value;
    return (
      [center.x, center.y, width, depth].every(isGridCentimetre) &&
      width > 0 &&
      depth > 0
    );
  }
  get hasValidHeight(): boolean {
    const { height } = this.value;
    return height === undefined || (isGridCentimetre(height) && height > 0);
  }
  get orientedClearance(): OrientedRect | undefined {
    const clearance = this.value.clearance;
    if (!clearance) return undefined;
    const { front, back, left, right } = clearance;
    const localX = (right - left) / 2;
    const localY = (front - back) / 2;
    const center = rotatePointAround(
      {
        x: this.value.center.x + localX,
        y: this.value.center.y + localY,
      },
      this.value.center,
      this.value.rotation,
    );
    return {
      center,
      width: this.value.width + left + right,
      height: this.value.depth + front + back,
      rotationDeg: this.value.rotation,
    };
  }
  get clearanceBounds(): Bounds | undefined {
    const clearance = this.orientedClearance;
    return clearance === undefined ? undefined : orientedRectBounds(clearance);
  }
  get hasValidClearance(): boolean {
    const clearance = this.value.clearance;
    return (
      !clearance ||
      Object.values(clearance).every(
        (value) => isGridCentimetre(value) && value >= 0,
      )
    );
  }
  intersectsBounds(bounds: Bounds): boolean {
    return orientedRectOverlapsBounds(this.orientedFootprint, bounds);
  }
  clearanceOverlaps(bounds: Bounds): boolean {
    const clearance = this.orientedClearance;
    return (
      clearance !== undefined && orientedRectOverlapsBounds(clearance, bounds)
    );
  }
  clearanceOverlapsObject(other: PlanObject): boolean {
    const clearance = this.orientedClearance;
    return (
      clearance !== undefined &&
      orientedRectsOverlap(clearance, other.orientedFootprint)
    );
  }
  collidesWith(other: PlanObject): boolean {
    return orientedRectsOverlap(
      this.orientedFootprint,
      other.orientedFootprint,
    );
  }
}

/** Domain object: owns cross-storey stair matching behavior. */
export class StairOccurrence {
  constructor(readonly value: Stair) {}

  obstructsDoorApproach(approach: Bounds): boolean {
    return boundsOverlap(this.value.bounds, approach);
  }
  matchesCounterpart(other: StairOccurrence): boolean {
    return (
      this.value.run === other.value.run &&
      sameBounds(this.value.bounds, other.value.bounds)
    );
  }

  isContainedBy(voidBounds: Bounds): boolean {
    return containsBounds(voidBounds, this.value.bounds);
  }

  /** The point that decides which derived face a stair lands in. */
  get center(): Point {
    const { x, y, width, height } = this.value.bounds;
    return { x: x + width / 2, y: y + height / 2 };
  }

  footprintOffsetCm(other: StairOccurrence): number {
    const left = this.value.bounds;
    const right = other.value.bounds;
    return (
      Math.abs(left.x - right.x) +
      Math.abs(left.y - right.y) +
      Math.abs(left.width - right.width) +
      Math.abs(left.height - right.height)
    );
  }
}

/** Domain object: owns room seed-to-face matching behavior. */
export class RoomSeed {
  constructor(readonly point: Point) {}
  belongsTo(face: Bounds | undefined): boolean {
    return face !== undefined && containsPoint(face, this.point);
  }
}

/** Domain object: owns exterior site element geometry (terraces, porches, driveways, eaves, columns, entry arrows). */
export class SiteFeature {
  constructor(readonly value: SiteElement) {}

  get polygonPoints(): readonly Point[] {
    if (this.value.points && this.value.points.length >= 3)
      return this.value.points;
    if (!this.value.bounds) return [];
    const { x, y, width, height } = this.value.bounds;
    return [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ];
  }

  get bounds(): Bounds | undefined {
    if (this.value.bounds) return this.value.bounds;
    const pts = this.polygonPoints;
    if (pts.length < 3) return undefined;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  get hasValidGeometry(): boolean {
    const b = this.bounds;
    if (!b || b.width <= 0 || b.height <= 0) return false;
    if (this.value.bounds) {
      const { x, y, width, height } = this.value.bounds;
      if (![x, y, width, height].every(isGridCentimetre)) return false;
    }
    if (this.value.points) {
      if (
        this.value.points.length < 3 ||
        !this.value.points.every(
          (p) => isGridCentimetre(p.x) && isGridCentimetre(p.y),
        )
      )
        return false;
    }
    return true;
  }

  get areaCm2(): number {
    const pts = this.polygonPoints;
    if (pts.length < 3) return 0;
    const signed =
      pts.reduce((sum, point, index) => {
        const next = pts[(index + 1) % pts.length];
        return next ? sum + point.x * next.y - next.x * point.y : sum;
      }, 0) / 2;
    return Math.abs(signed);
  }
}
