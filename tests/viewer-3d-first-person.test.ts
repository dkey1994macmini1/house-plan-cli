import { describe, expect, it } from "vitest";
import { resolvePlan } from "../src/modules/plan/index.js";
import {
  defaultPersonPosition,
  FirstPersonWalker,
  FirstPersonWallModeMemory,
  firstPersonEyeHeightCm,
  firstPersonGlidePoint,
  floorPointFromRay,
  interiorFloorPoint,
  lookYawToward,
  maxFirstPersonPitchDegrees,
  maxFirstPersonPitchRadians,
  miniMapPointerToWorld,
  miniMapProjectionFor,
  normalizedYaw,
  pointLiesOnStoreyFloor,
  viewConeForPose,
  walkInputFromKeys,
} from "../src/modules/viewer3d/first-person.js";
import {
  buildPlan3dScene,
  type Storey3dScene,
} from "../src/modules/viewer3d/index.js";
import {
  groundOperations,
  planFromOperations,
  twoStoreyOperations,
} from "./comments-fixture.js";

const groundStorey = (): Storey3dScene => {
  const scene = buildPlan3dScene(
    resolvePlan(planFromOperations(groundOperations())),
  );
  const storey = scene.storeys[0];
  if (!storey) throw new Error("Expected a ground storey");
  return storey;
};

const twoStoreyScenes = (): readonly Storey3dScene[] =>
  buildPlan3dScene(resolvePlan(planFromOperations(twoStoreyOperations())))
    .storeys;

describe("first-person walker", () => {
  it("places the eye at 168 cm above the active floor and keeps the person pin at floor level", () => {
    const walker = FirstPersonWalker.at({ x: 120, z: -50 }, 0);
    expect(firstPersonEyeHeightCm).toBe(168);
    expect(walker.eyePosition).toEqual({ x: 120, y: 168, z: -50 });
    expect(walker.position).toEqual({ x: 120, z: -50 });
    expect(walker.pose).toEqual({ x: 120, z: -50, yaw: 0, pitch: 0 });
  });

  it("turns a full 360 degrees in yaw and clamps pitch at ±75 degrees", () => {
    const walker = FirstPersonWalker.at({ x: 0, z: 0 }, 0);
    walker.lookBy(Math.PI, 0);
    expect(walker.yaw).toBeCloseTo(Math.PI, 6);
    walker.lookBy(Math.PI / 2, 0);
    expect(walker.yaw).toBeCloseTo(-Math.PI / 2, 6);
    walker.lookBy(0, 100);
    expect(walker.pitch).toBeCloseTo(maxFirstPersonPitchRadians, 6);
    expect((walker.pitch * 180) / Math.PI).toBeCloseTo(
      maxFirstPersonPitchDegrees,
      6,
    );
    walker.lookBy(0, -100);
    expect(walker.pitch).toBeCloseTo(-maxFirstPersonPitchRadians, 6);
    expect(normalizedYaw(Math.PI * 3)).toBeCloseTo(Math.PI, 6);
    expect(normalizedYaw(-Math.PI * 3)).toBeCloseTo(Math.PI, 6);
  });

  it("walks forward, strafes and normalizes diagonal movement at human pace", () => {
    const forward = FirstPersonWalker.at({ x: 0, z: 0 }, 0);
    forward.walk({ forward: 1, strafe: 0 }, 1);
    expect(forward.position.x).toBeCloseTo(0, 6);
    expect(forward.position.z).toBeCloseTo(-180, 6);

    const strafe = FirstPersonWalker.at({ x: 0, z: 0 }, 0);
    strafe.walk({ forward: 0, strafe: 1 }, 1);
    expect(strafe.position.x).toBeCloseTo(180, 6);
    expect(strafe.position.z).toBeCloseTo(0, 6);

    const diagonal = FirstPersonWalker.at({ x: 0, z: 0 }, 0);
    diagonal.walk({ forward: 1, strafe: 1 }, 1);
    expect(Math.hypot(diagonal.position.x, diagonal.position.z)).toBeCloseTo(
      180,
      6,
    );

    const turned = FirstPersonWalker.at({ x: 0, z: 0 }, Math.PI / 2);
    expect(turned.forwardDirection().x).toBeCloseTo(-1, 6);
    expect(turned.rightDirection().z).toBeCloseTo(-1, 6);
    turned.walk({ forward: 1, strafe: 0 }, 1);
    expect(turned.position.x).toBeCloseTo(-180, 6);
    expect(turned.position.z).toBeCloseTo(0, 6);
  });

  it("maps WASD and arrow keys to walk axes", () => {
    expect(walkInputFromKeys(new Set(["KeyW", "ArrowRight"]))).toEqual({
      forward: 1,
      strafe: 1,
    });
    expect(walkInputFromKeys(new Set(["KeyS", "KeyA"]))).toEqual({
      forward: -1,
      strafe: -1,
    });
    expect(walkInputFromKeys(new Set(["ArrowDown", "KeyD"]))).toEqual({
      forward: -1,
      strafe: 1,
    });
    expect(walkInputFromKeys(new Set(["KeyQ"]))).toEqual({
      forward: 0,
      strafe: 0,
    });
  });

  it("derives a look yaw toward a target and points the FOV cone along it", () => {
    const yaw = lookYawToward({ x: 0, z: 0 }, { x: 100, z: 0 });
    expect(yaw).toBeCloseTo(-Math.PI / 2, 6);
    const walker = FirstPersonWalker.at({ x: 100, z: -50 }, yaw);
    walker.lookBy(0, 0);
    const cone = walker.viewCone(200);
    expect(cone[0]).toEqual({ x: 100, z: -50 });
    expect(cone.length).toBeGreaterThan(2);
    const tip = cone[Math.floor(cone.length / 2)];
    if (!tip) throw new Error("Expected cone tip");
    expect(tip.x).toBeGreaterThan(290);
    expect(Math.abs(tip.z + 50)).toBeLessThan(1);

    const straight = viewConeForPose({ x: 0, z: 0, yaw: 0, pitch: 0 }, 100);
    const forwardTip = straight[Math.floor(straight.length / 2)];
    if (!forwardTip) throw new Error("Expected cone tip");
    expect(forwardTip.x).toBeCloseTo(0, 5);
    expect(forwardTip.z).toBeCloseTo(-100, 5);
  });
});

describe("first-person interior placement", () => {
  it("drops the person at the largest open floor rectangle centre, avoiding walls and stair voids", () => {
    const ground = groundStorey();
    const position = defaultPersonPosition(ground);
    expect(pointLiesOnStoreyFloor(ground, position)).toBe(true);
    for (const wall of ground.wallPieces) {
      const { min, max } = wall.bounds;
      const insideWall =
        position.x > min.x &&
        position.x < max.x &&
        position.z > min.z &&
        position.z < max.z;
      expect(insideWall).toBe(false);
    }

    const upper = twoStoreyScenes()[1];
    if (!upper) throw new Error("Expected upper storey");
    const upperPosition = defaultPersonPosition(upper);
    expect(pointLiesOnStoreyFloor(upper, upperPosition)).toBe(true);
    const stairVoid = { xMin: 480, xMax: 570, zMin: -300, zMax: -40 };
    const insideStairVoid =
      upperPosition.x > stairVoid.xMin &&
      upperPosition.x < stairVoid.xMax &&
      upperPosition.z > stairVoid.zMin &&
      upperPosition.z < stairVoid.zMax;
    expect(insideStairVoid).toBe(false);
  });

  it("clamps free mini-map points onto the nearest floor and preserves interior points", () => {
    const ground = groundStorey();
    const inside = { x: 300, z: -200 };
    expect(interiorFloorPoint(ground, inside)).toEqual(inside);
    const outside = { x: -500, z: -900 };
    const clamped = interiorFloorPoint(ground, outside);
    expect(pointLiesOnStoreyFloor(ground, clamped)).toBe(true);
    expect(clamped.x).toBeGreaterThanOrEqual(ground.framing.min.x);
    expect(clamped.z).toBeGreaterThanOrEqual(ground.framing.min.z);
    expect(pointLiesOnStoreyFloor(ground, outside)).toBe(false);
  });

  it("clamps every glide sample onto the floor so paths never cross a stair void", () => {
    const upper = twoStoreyScenes()[1];
    if (!upper) throw new Error("Expected upper storey");
    const from = { x: 400, z: -200 };
    const to = { x: 585, z: -200 };
    expect(pointLiesOnStoreyFloor(upper, from)).toBe(true);
    expect(pointLiesOnStoreyFloor(upper, to)).toBe(true);
    let crossedVoid = false;
    for (let step = 0; step <= 40; step++) {
      const progress = step / 40;
      const point = firstPersonGlidePoint(from, to, progress, upper);
      expect(pointLiesOnStoreyFloor(upper, point)).toBe(true);
      const insideStairVoid =
        point.x > 480 && point.x < 570 && point.z > -300 && point.z < -40;
      if (insideStairVoid) crossedVoid = true;
    }
    expect(crossedVoid).toBe(false);
  });

  it("intersects a view ray with the floor plane and rejects parallel/backward rays", () => {
    const hit = floorPointFromRay(
      { x: 10, y: 168, z: -20 },
      { x: 0, y: -1, z: -1 },
    );
    expect(hit).not.toBeNull();
    expect(hit?.x).toBeCloseTo(10, 6);
    expect(hit?.z).toBeCloseTo(-188, 6);
    expect(
      floorPointFromRay({ x: 0, y: 168, z: 0 }, { x: 0, y: 0, z: -1 }),
    ).toBeNull();
    expect(
      floorPointFromRay({ x: 0, y: 168, z: 0 }, { x: 0, y: 1, z: 0 }),
    ).toBeNull();
  });
});

describe("first-person mini-map projection", () => {
  it("maps world points to normalized mini-map fractions and back", () => {
    const ground = groundStorey();
    const projection = miniMapProjectionFor(ground);
    expect(projection.width).toBeGreaterThan(0);
    expect(projection.depth).toBeGreaterThan(0);
    const minCorner = projection.worldToFraction({
      x: projection.minX,
      z: projection.minZ,
    });
    expect(minCorner.x).toBeCloseTo(0, 6);
    expect(minCorner.y).toBeCloseTo(0, 6);
    const maxCorner = projection.worldToFraction({
      x: projection.maxX,
      z: projection.maxZ,
    });
    expect(maxCorner.x).toBeCloseTo(1, 6);
    expect(maxCorner.y).toBeCloseTo(1, 6);
    const world = { x: 210, z: -140 };
    const fraction = projection.worldToFraction(world);
    const roundTrip = projection.fractionToWorld(fraction.x, fraction.y);
    expect(roundTrip.x).toBeCloseTo(world.x, 6);
    expect(roundTrip.z).toBeCloseTo(world.z, 6);
  });

  it("converts mini-map pointer coordinates into clamped world floor points", () => {
    const ground = groundStorey();
    const projection = miniMapProjectionFor(ground);
    const rect = { left: 10, top: 20, width: 220, height: 150 };
    const center = miniMapPointerToWorld(projection, rect, 120, 95);
    expect(center).not.toBeNull();
    expect(center?.x).toBeCloseTo((projection.minX + projection.maxX) / 2, 6);
    expect(center?.z).toBeCloseTo((projection.minZ + projection.maxZ) / 2, 6);
    const clampedLeft = miniMapPointerToWorld(projection, rect, -50, 95);
    expect(clampedLeft?.x).toBeCloseTo(projection.minX, 6);
    expect(
      miniMapPointerToWorld(
        projection,
        { left: 0, top: 0, width: 0, height: 100 },
        10,
        10,
      ),
    ).toBeNull();
  });
});

describe("first-person wall mode memory", () => {
  it("forces full walls while walking and restores the previous wall mode on exit", () => {
    const memory = new FirstPersonWallModeMemory();
    expect(memory.isWalking).toBe(false);
    expect(memory.enter("cutaway")).toBe("full");
    expect(memory.isWalking).toBe(true);
    expect(memory.enter("section")).toBe("full");
    expect(memory.exit()).toBe("cutaway");
    expect(memory.isWalking).toBe(false);
    expect(memory.enter("section")).toBe("full");
    expect(memory.exit()).toBe("section");
    expect(memory.enter("full")).toBe("full");
    expect(memory.exit()).toBe("full");
  });
});
