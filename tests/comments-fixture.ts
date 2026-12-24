import {
  MessageIdSchema,
  ProposalIdSchema,
  ThreadIdSchema,
} from "../src/modules/comments/schema.js";
import type { HousePlan, Operation } from "../src/modules/plan/index.js";
import { apply, emptyPlan } from "../src/modules/plan/index.js";

export const outerWalls = (
  level: string,
  prefix: string,
  width: number,
  height: number,
): Operation[] => [
  {
    kind: "wall.upsert",
    level,
    entity: {
      name: `${prefix}-south`,
      a: { x: 0, y: 0 },
      b: { x: width, y: 0 },
      thickness: 20,
      kind: "exterior",
    },
  },
  {
    kind: "wall.upsert",
    level,
    entity: {
      name: `${prefix}-east`,
      a: { x: width, y: 0 },
      b: { x: width, y: height },
      thickness: 20,
      kind: "exterior",
    },
  },
  {
    kind: "wall.upsert",
    level,
    entity: {
      name: `${prefix}-north`,
      a: { x: width, y: height },
      b: { x: 0, y: height },
      thickness: 20,
      kind: "exterior",
    },
  },
  {
    kind: "wall.upsert",
    level,
    entity: {
      name: `${prefix}-west`,
      a: { x: 0, y: height },
      b: { x: 0, y: 0 },
      thickness: 20,
      kind: "exterior",
    },
  },
];

export const groundOperations = (): Operation[] => [
  { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
  ...outerWalls("ground", "floor", 600, 400),
  {
    kind: "room.upsert",
    level: "ground",
    entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
  },
  {
    kind: "opening.upsert",
    level: "ground",
    entity: {
      name: "entry",
      wall: "floor-south",
      type: "door",
      variant: "single",
      offset: 150,
      width: 90,
      hinge: "left",
      swing: "in",
    },
  },
  {
    kind: "object.upsert",
    level: "ground",
    entity: {
      name: "sofa",
      label: "Sofa",
      center: { x: 300, y: 180 },
      width: 220,
      depth: 90,
      rotation: 0,
    },
  },
];

export const twoStoreyOperations = (): Operation[] => [
  { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
  ...outerWalls("ground", "ground", 600, 400),
  {
    kind: "room.upsert",
    level: "ground",
    entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
  },
  {
    kind: "opening.upsert",
    level: "ground",
    entity: {
      name: "entry",
      wall: "ground-south",
      type: "door",
      variant: "single",
      offset: 150,
      width: 90,
      hinge: "left",
      swing: "in",
    },
  },
  {
    kind: "object.upsert",
    level: "ground",
    entity: {
      name: "sofa",
      label: "Sofa",
      center: { x: 300, y: 180 },
      width: 220,
      depth: 90,
      rotation: 0,
    },
  },
  {
    kind: "stair.upsert",
    level: "ground",
    entity: {
      name: "stairs-up",
      run: "main",
      direction: "up",
      bounds: { x: 480, y: 40, width: 90, height: 260 },
    },
  },
  { kind: "level.upsert", name: "upper", elevationCm: 280, order: 1 },
  ...outerWalls("upper", "upper", 600, 400),
  {
    kind: "room.upsert",
    level: "upper",
    entity: { name: "landing", type: "circulation", seed: { x: 240, y: 200 } },
  },
  {
    kind: "stair.upsert",
    level: "upper",
    entity: {
      name: "stairs-down",
      run: "main",
      direction: "down",
      bounds: { x: 480, y: 40, width: 90, height: 260 },
    },
  },
  {
    kind: "void.upsert",
    level: "upper",
    entity: {
      name: "stairs-void",
      bounds: { x: 480, y: 40, width: 90, height: 260 },
    },
  },
];

export const planFromOperations = (operations: Operation[]): HousePlan => {
  const applied = apply(emptyPlan(), 0, operations);
  if ("ok" in applied)
    throw new Error(
      `Fixture plan did not apply: ${JSON.stringify(applied.error)}`,
    );
  return applied;
};

export const groundPlan = (): HousePlan =>
  planFromOperations(groundOperations());

export const twoStoreyPlan = (): HousePlan =>
  planFromOperations(twoStoreyOperations());

export const threadId = (value: string) => ThreadIdSchema.make(value);
export const proposalId = (value: string) => ProposalIdSchema.make(value);

export const fixedClock = () => {
  let tick = 0;
  const nextId = () => {
    tick += 1;
    return `id-${String(tick).padStart(4, "0")}`;
  };
  return {
    now: () => {
      tick += 1;
      return new Date(Date.UTC(2026, 0, 1) + tick * 1000).toISOString();
    },
    newThreadId: () => ThreadIdSchema.make(nextId()),
    newProposalId: () => ProposalIdSchema.make(nextId()),
    newMessageId: () => MessageIdSchema.make(nextId()),
  };
};
