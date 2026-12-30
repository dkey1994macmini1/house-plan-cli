/** Canonical built-in furniture kinds that have dedicated 2D and 3D symbols. */
export const builtInFurnitureKinds = [
  "armchair",
  "bathtub",
  "bed_double",
  "bed_single",
  "bench",
  "bidet",
  "car",
  "coffee_table",
  "cooktop",
  "desk",
  "dining_set",
  "dining_table",
  "dishwasher",
  "double_sink",
  "dresser",
  "fireplace",
  "fridge",
  "kitchen_base",
  "kitchen_island",
  "nightstand",
  "pantry",
  "shelving",
  "shower",
  "sideboard",
  "sink",
  "sofa",
  "sofa_corner",
  "tall_cabinet",
  "toilet",
  "tv_unit",
  "wardrobe",
  "washer",
] as const;

export type BuiltInFurnitureKind = (typeof builtInFurnitureKinds)[number];

export const isBuiltInFurnitureKind = (
  kind: unknown,
): kind is BuiltInFurnitureKind =>
  builtInFurnitureKinds.some((candidate) => candidate === kind);
