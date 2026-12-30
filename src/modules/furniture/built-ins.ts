import type { BuiltInFurnitureKind } from "../plan/index.js";
import type { ResolvedPreset } from "./schema.js";

type BuiltInPreset = ResolvedPreset & Readonly<{ kind: BuiltInFurnitureKind }>;

const sofaErgonomics = [
  "Leave 45-60 cm between seat front and coffee table for legroom and passage.",
  "Keep 90-120 cm for primary circulation paths passing the seating group.",
] as const;

const doubleBedErgonomics = [
  "Leave 60-75 cm on both sides for getting in/out and making the bed (50-60 cm tight minimum).",
  "Leave 60-90 cm at the foot of the bed for passage (90-100 cm if facing a wardrobe).",
] as const;

const singleBedErgonomics = [
  "Leave 60-75 cm along the open side and 60-90 cm at the foot (one long side may sit flush against a wall).",
] as const;

const diningTableErgonomics = [
  "Allow 60-70 cm table width per diner.",
  "Leave >= 75-80 cm from table edges to walls for chair pull-out, or 100-120 cm if people walk behind seated diners.",
] as const;

const deskErgonomics = [
  "Leave >= 90 cm behind the desk edge for chair pull-out (120 cm if a walkway passes behind).",
] as const;

const kitchenCabinetErgonomics = [
  "Leave 90-105 cm work aisle in front of base cabinets (120 cm in galley kitchens or opposite an island).",
  "Allow a ~5 cm filler strip where doors or drawers meet a perpendicular wall.",
] as const;

const wardrobeErgonomics = [
  "Leave 80-90 cm clear zone in front for hinged doors or drawers (75-90 cm passage is enough for sliding doors).",
  "Avoid overlapping the room entry door swing with the wardrobe access zone.",
] as const;

const storageUnitErgonomics = [
  "Leave >= 75-90 cm clear floor space in front for opening doors or drawers and passing comfortably.",
] as const;

const vanityErgonomics = [
  "Leave >= 60-75 cm clear standing space in front and >= 20 cm elbow clearance from adjacent walls or fixtures.",
] as const;

const builtIn = (
  id: string,
  label: string,
  width: number,
  depth: number,
  height: number,
  kind: BuiltInFurnitureKind,
  ergonomics?: readonly string[],
): BuiltInPreset => ({
  id,
  kind,
  label,
  width,
  depth,
  height,
  ...(ergonomics === undefined ? {} : { ergonomics }),
  source: "built-in",
});

/**
 * Standard built-in catalog aligned to modular European (IKEA) dimensions
 * in centimetres (width x depth x height).
 */
export const builtInPresets: readonly BuiltInPreset[] = [
  // Living room & seating
  builtIn("sofa", "Sofa (3-seat)", 228, 95, 88, "sofa", sofaErgonomics),
  builtIn("sofa.2seat", "Sofa (2-seat)", 190, 95, 88, "sofa", sofaErgonomics),
  builtIn(
    "sofa_corner",
    "Corner sofa",
    280,
    210,
    88,
    "sofa_corner",
    sofaErgonomics,
  ),
  builtIn(
    "sofa.chaise",
    "Sofa with chaise",
    280,
    163,
    88,
    "sofa_corner",
    sofaErgonomics,
  ),
  builtIn(
    "sofa.bed_corner",
    "Corner sofa-bed",
    230,
    151,
    88,
    "sofa_corner",
    sofaErgonomics,
  ),
  builtIn("armchair", "Armchair", 90, 97, 88, "armchair", [
    "Leave 45-60 cm in front for legroom and 75-90 cm for nearby circulation.",
  ]),
  builtIn("coffee_table", "Coffee table", 110, 60, 45, "coffee_table", [
    "Place 45-50 cm from the sofa seat edge for comfortable reach and legroom.",
  ]),
  builtIn("tv_unit.120x40", "TV unit 120×40", 120, 40, 50, "tv_unit", [
    "Keep 180-300 cm viewing distance from sofa seating depending on screen size.",
  ]),
  builtIn("tv_unit.180x40", "TV unit 180×40", 180, 40, 50, "tv_unit", [
    "Keep 180-300 cm viewing distance from sofa seating depending on screen size.",
  ]),
  builtIn(
    "sideboard.120x40",
    "Sideboard 120×40",
    120,
    40,
    75,
    "sideboard",
    storageUnitErgonomics,
  ),
  builtIn(
    "bookshelf.40x28",
    "Bookshelf 40×28",
    40,
    28,
    202,
    "shelving",
    storageUnitErgonomics,
  ),
  builtIn(
    "bookshelf.80x28",
    "Bookshelf 80×28",
    80,
    28,
    202,
    "shelving",
    storageUnitErgonomics,
  ),
  builtIn(
    "shelving.77x39",
    "Cube shelving 77×39",
    77,
    39,
    77,
    "shelving",
    storageUnitErgonomics,
  ),
  builtIn(
    "shelving.147x39",
    "Cube shelving 147×39",
    147,
    39,
    77,
    "shelving",
    storageUnitErgonomics,
  ),
  builtIn("fireplace", "Fireplace", 100, 50, 100, "fireplace", [
    "Keep >= 90-100 cm clear hearth/safety zone in front of the firebox away from combustible furniture.",
  ]),

  // Bedroom (outer frame footprints for standard EU mattresses)
  builtIn(
    "bed_single",
    "Single bed (90×200)",
    105,
    209,
    100,
    "bed_single",
    singleBedErgonomics,
  ),
  builtIn(
    "bed_double",
    "Double bed (160×200)",
    176,
    209,
    100,
    "bed_double",
    doubleBedErgonomics,
  ),
  builtIn(
    "bed_king",
    "King bed (180×200)",
    196,
    209,
    100,
    "bed_double",
    doubleBedErgonomics,
  ),
  builtIn(
    "bed.80x200",
    "Bed 80×200 (frame)",
    95,
    209,
    100,
    "bed_single",
    singleBedErgonomics,
  ),
  builtIn(
    "bed.90x200",
    "Bed 90×200 (frame)",
    105,
    209,
    100,
    "bed_single",
    singleBedErgonomics,
  ),
  builtIn(
    "bed.120x200",
    "Bed 120×200 (frame)",
    135,
    209,
    100,
    "bed_single",
    singleBedErgonomics,
  ),
  builtIn(
    "bed.140x200",
    "Bed 140×200 (frame)",
    155,
    209,
    100,
    "bed_double",
    doubleBedErgonomics,
  ),
  builtIn(
    "bed.160x200",
    "Bed 160×200 (frame)",
    176,
    209,
    100,
    "bed_double",
    doubleBedErgonomics,
  ),
  builtIn(
    "bed.180x200",
    "Bed 180×200 (frame)",
    196,
    209,
    100,
    "bed_double",
    doubleBedErgonomics,
  ),
  builtIn("nightstand", "Nightstand 40×48", 40, 48, 55, "nightstand", [
    "Fits beside a bed within the 60-75 cm side access zone.",
  ]),
  builtIn(
    "dresser.80x48",
    "Dresser 80×48",
    80,
    48,
    78,
    "dresser",
    storageUnitErgonomics,
  ),
  builtIn(
    "dresser.160x48",
    "Dresser 160×48",
    160,
    48,
    78,
    "dresser",
    storageUnitErgonomics,
  ),

  // Wardrobes (50/75/100/150/200 modular frames, 58 cm standard / 35 cm shallow)
  builtIn(
    "wardrobe",
    "Wardrobe 150×58",
    150,
    58,
    236,
    "wardrobe",
    wardrobeErgonomics,
  ),
  builtIn(
    "wardrobe.50x58",
    "Wardrobe 50×58",
    50,
    58,
    236,
    "wardrobe",
    wardrobeErgonomics,
  ),
  builtIn(
    "wardrobe.75x58",
    "Wardrobe 75×58",
    75,
    58,
    236,
    "wardrobe",
    wardrobeErgonomics,
  ),
  builtIn(
    "wardrobe.100x58",
    "Wardrobe 100×58",
    100,
    58,
    236,
    "wardrobe",
    wardrobeErgonomics,
  ),
  builtIn(
    "wardrobe.150x58",
    "Wardrobe 150×58",
    150,
    58,
    236,
    "wardrobe",
    wardrobeErgonomics,
  ),
  builtIn(
    "wardrobe.200x58",
    "Wardrobe 200×58",
    200,
    58,
    236,
    "wardrobe",
    wardrobeErgonomics,
  ),
  builtIn(
    "wardrobe.50x35",
    "Wardrobe 50×35",
    50,
    35,
    236,
    "wardrobe",
    wardrobeErgonomics,
  ),
  builtIn(
    "wardrobe.75x35",
    "Wardrobe 75×35",
    75,
    35,
    236,
    "wardrobe",
    wardrobeErgonomics,
  ),
  builtIn(
    "wardrobe.100x35",
    "Wardrobe 100×35",
    100,
    35,
    236,
    "wardrobe",
    wardrobeErgonomics,
  ),

  // Dining & home office
  builtIn(
    "dining_set",
    "Dining set",
    200,
    160,
    75,
    "dining_set",
    diningTableErgonomics,
  ),
  builtIn(
    "dining_table.120x80",
    "Dining table 120×80",
    120,
    80,
    75,
    "dining_table",
    diningTableErgonomics,
  ),
  builtIn(
    "dining_table.180x80",
    "Dining table 180×80",
    180,
    80,
    75,
    "dining_table",
    diningTableErgonomics,
  ),
  builtIn(
    "dining_table.180x90",
    "Dining table 180×90",
    180,
    90,
    75,
    "dining_table",
    diningTableErgonomics,
  ),
  builtIn(
    "dining_table.240x90",
    "Dining table 240×90",
    240,
    90,
    75,
    "dining_table",
    diningTableErgonomics,
  ),
  builtIn("desk", "Desk 120×60", 120, 60, 75, "desk", deskErgonomics),
  builtIn("desk.120x60", "Desk 120×60", 120, 60, 75, "desk", deskErgonomics),
  builtIn("desk.140x60", "Desk 140×60", 140, 60, 75, "desk", deskErgonomics),
  builtIn("desk.140x80", "Desk 140×80", 140, 80, 75, "desk", deskErgonomics),
  builtIn("desk.160x80", "Desk 160×80", 160, 80, 75, "desk", deskErgonomics),

  // Kitchen modular cabinets (20/30/40/60/80 x 60 & 37) + appliances
  builtIn(
    "kitchen.base.20",
    "Kitchen base 20×60",
    20,
    60,
    90,
    "kitchen_base",
    kitchenCabinetErgonomics,
  ),
  builtIn(
    "kitchen.base.30",
    "Kitchen base 30×60",
    30,
    60,
    90,
    "kitchen_base",
    kitchenCabinetErgonomics,
  ),
  builtIn(
    "kitchen.base.40",
    "Kitchen base 40×60",
    40,
    60,
    90,
    "kitchen_base",
    kitchenCabinetErgonomics,
  ),
  builtIn(
    "kitchen.base.60",
    "Kitchen base 60×60",
    60,
    60,
    90,
    "kitchen_base",
    kitchenCabinetErgonomics,
  ),
  builtIn(
    "kitchen.base.80",
    "Kitchen base 80×60",
    80,
    60,
    90,
    "kitchen_base",
    kitchenCabinetErgonomics,
  ),
  builtIn(
    "kitchen.base.60x37",
    "Kitchen base 60×37",
    60,
    37,
    90,
    "kitchen_base",
    kitchenCabinetErgonomics,
  ),
  builtIn(
    "kitchen.base.80x37",
    "Kitchen base 80×37",
    80,
    37,
    90,
    "kitchen_base",
    kitchenCabinetErgonomics,
  ),
  builtIn(
    "kitchen.corner.88",
    "Kitchen corner 88×88",
    87.5,
    87.5,
    90,
    "kitchen_base",
    kitchenCabinetErgonomics,
  ),
  builtIn(
    "kitchen.corner.128",
    "Kitchen corner 128×68",
    127.5,
    67.5,
    90,
    "kitchen_base",
    kitchenCabinetErgonomics,
  ),
  builtIn(
    "kitchen.tall.60",
    "Kitchen tall cabinet 60×60",
    60,
    60,
    220,
    "pantry",
    kitchenCabinetErgonomics,
  ),
  builtIn("kitchen_island", "Kitchen island", 180, 90, 90, "kitchen_island", [
    "Leave 90-105 cm work aisle for one cook or 120 cm for two cooks / opposite appliances (dishwasher, oven).",
    "For island seating, allow 60 cm width per seat and 90-110 cm behind seated diners for passage.",
  ]),
  builtIn("fridge", "Refrigerator", 60, 65, 186, "fridge", [
    "Leave >= 90-100 cm in front for door swing and >= 38-40 cm landing counter beside the handle side.",
    "Keep work-triangle legs between fridge, sink and cooktop at 120-270 cm each (total 400-790 cm).",
  ]),
  builtIn("cooktop", "Cooktop", 60, 60, 90, "cooktop", [
    "Leave >= 30-40 cm landing counter on both sides and >= 90-120 cm clear work aisle in front.",
    "Keep away from door swings and main through-traffic.",
  ]),
  builtIn("kitchen_sink", "Kitchen sink 80×60", 80, 60, 90, "sink", [
    "Leave 45-60 cm landing counter on each side and place the dishwasher within 90 cm.",
    "Keep work-triangle legs between fridge, sink and cooktop at 120-270 cm each.",
  ]),
  builtIn("kitchen_sink.60", "Kitchen sink 60×60", 60, 60, 90, "sink", [
    "Leave 45-60 cm landing counter on each side and place the dishwasher within 90 cm.",
    "Keep work-triangle legs between fridge, sink and cooktop at 120-270 cm each.",
  ]),
  builtIn("kitchen_sink.80", "Kitchen sink 80×60", 80, 60, 90, "sink", [
    "Leave 45-60 cm landing counter on each side and place the dishwasher within 90 cm.",
    "Keep work-triangle legs between fridge, sink and cooktop at 120-270 cm each.",
  ]),
  builtIn("dishwasher", "Dishwasher", 60, 60, 90, "dishwasher", [
    "Place within 90 cm of the kitchen sink.",
    "Leave >= 100-120 cm in front so the open door (~60 cm) still leaves standing and passing space.",
  ]),

  // Bathroom, laundry, entryway & garage
  builtIn("bathtub", "Bathtub 170×75", 170, 75, 58, "bathtub", [
    "Leave >= 60-75 cm clear floor space along the entry side for stepping out and drying off.",
  ]),
  builtIn("bathtub.150x70", "Bathtub 150×70", 150, 70, 58, "bathtub", [
    "Compact tub: leave >= 60-75 cm clear floor space along the entry side for stepping out and drying off.",
  ]),
  builtIn("bathtub.160x70", "Bathtub 160×70", 160, 70, 58, "bathtub", [
    "Leave >= 60-75 cm clear floor space along the entry side for stepping out and drying off.",
  ]),
  builtIn("bathtub.170x75", "Bathtub 170×75", 170, 75, 58, "bathtub", [
    "Leave >= 60-75 cm clear floor space along the entry side for stepping out and drying off.",
  ]),
  builtIn("bathtub.180x80", "Bathtub 180×80", 180, 80, 58, "bathtub", [
    "Comfort tub: leave >= 60-75 cm clear floor space along the entry side for stepping out and drying off.",
  ]),
  builtIn("shower", "Shower 90×90", 90, 90, 200, "shower", [
    "80x80 cm is the tight minimum; 90x90 cm+ is recommended for comfort.",
    "Leave >= 60-75 cm clear floor space in front of the shower entry; ensure door swing clears nearby fixtures.",
  ]),
  builtIn("shower.80x80", "Shower 80×80", 80, 80, 200, "shower", [
    "80x80 cm is the tight minimum; 90x90 cm+ is recommended for comfort.",
    "Leave >= 60-75 cm clear floor space in front of the shower entry; ensure door swing clears nearby fixtures.",
  ]),
  builtIn("shower.90x90", "Shower 90×90", 90, 90, 200, "shower", [
    "80x80 cm is the tight minimum; 90x90 cm+ is recommended for comfort.",
    "Leave >= 60-75 cm clear floor space in front of the shower entry; ensure door swing clears nearby fixtures.",
  ]),
  builtIn("shower.120x90", "Shower 120×90 (walk-in)", 120, 90, 200, "shower", [
    "Leave >= 60-75 cm clear floor space in front of the shower entry; ensure door swing clears nearby fixtures.",
  ]),
  builtIn("toilet", "Toilet", 40, 65, 78, "toilet", [
    "Keep centerline >= 38-45 cm from side walls or fixtures (>= 20 cm clear from bowl edge).",
    "Leave >= 60 cm clear floor space in front of the bowl (75-80 cm recommended).",
  ]),
  builtIn("bidet", "Bidet", 40, 60, 42, "bidet", [
    "Keep centerline >= 38-45 cm from side walls or toilet and leave >= 60-75 cm clear floor space in front.",
  ]),
  builtIn("sink", "Sink 60×49", 60, 49, 85, "sink", vanityErgonomics),
  builtIn("sink.45x35", "Compact WC sink 45×35", 45, 35, 85, "sink", [
    "Compact hand basin for guest WCs; leave >= 60 cm standing space in front and keep clear of door swing.",
  ]),
  builtIn("double_sink", "Double sink 120×49", 120, 49, 85, "double_sink", [
    "Keep basin centerlines >= 76-90 cm apart and >= 38-50 cm from side walls; leave >= 60-75 cm clear space in front.",
  ]),
  builtIn("vanity.60x49", "Vanity 60×49", 60, 49, 85, "sink", vanityErgonomics),
  builtIn("vanity.80x49", "Vanity 80×49", 80, 49, 85, "sink", vanityErgonomics),
  builtIn(
    "vanity.100x49",
    "Vanity 100×49",
    100,
    49,
    85,
    "sink",
    vanityErgonomics,
  ),
  builtIn("vanity.120x49", "Vanity 120×49", 120, 49, 85, "double_sink", [
    "Keep basin centerlines >= 76-90 cm apart and >= 38-50 cm from side walls; leave >= 60-75 cm clear space in front.",
  ]),
  builtIn(
    "bathroom_tall.40x35",
    "Bathroom tall cabinet 40×35",
    40,
    35,
    190,
    "tall_cabinet",
    storageUnitErgonomics,
  ),
  builtIn("washer", "Washing machine", 60, 60, 85, "washer", [
    "Leave >= 100-120 cm clear floor space in front of front-loading laundry machines for crouching and baskets.",
  ]),
  builtIn("entry_bench", "Entry bench", 100, 40, 45, "bench", [
    "Leave 90-120 cm clear space in front for sitting and changing shoes without blocking the entry door swing.",
  ]),
  builtIn("car", "Car", 185, 450, 150, "car", [
    "Leave 80-100 cm clearance on access sides to open car doors comfortably (single garage >= 270x500 cm, comfort 300x550 cm).",
  ]),
];
