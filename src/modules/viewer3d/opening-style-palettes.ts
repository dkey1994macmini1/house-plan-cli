import type { OpeningStyle } from "./opening-style-catalog.js";

export type OpeningStyleColors = Readonly<{
  windowFrame: number;
  doorGlazedFrame: number;
  doorSolidFrame: number;
  doorPanel: number;
  doorExteriorFrame: number;
  doorExteriorPanel: number;
  hardware: number;
}>;

/** Fixed finish colours for the non-original styles in the light theme; Original follows the theme palette. */
export const openingStyleColors: Readonly<
  Record<Exclude<OpeningStyle, "original">, OpeningStyleColors>
> = {
  farmhouse: {
    windowFrame: 0xf2ede3,
    doorGlazedFrame: 0xf2ede3,
    doorSolidFrame: 0xf2ede3,
    doorPanel: 0xe8e1d3,
    doorExteriorFrame: 0xc5a47e,
    doorExteriorPanel: 0xc5a47e,
    hardware: 0x3b342c,
  },
  "modern-barn": {
    windowFrame: 0x2a2e33,
    doorGlazedFrame: 0x2a2e33,
    doorSolidFrame: 0x2a2e33,
    doorPanel: 0x2a2e33,
    doorExteriorFrame: 0x2a2e33,
    doorExteriorPanel: 0x2a2e33,
    hardware: 0x8e979f,
  },
  japandi: {
    windowFrame: 0xd6be9b,
    doorGlazedFrame: 0xd6be9b,
    doorSolidFrame: 0xd6be9b,
    doorPanel: 0xd6be9b,
    doorExteriorFrame: 0xd6be9b,
    doorExteriorPanel: 0xd6be9b,
    hardware: 0x4a4238,
  },
  "mid-century": {
    windowFrame: 0x9b5b36,
    doorGlazedFrame: 0x9b5b36,
    doorSolidFrame: 0x9b5b36,
    doorPanel: 0x7f4a2c,
    doorExteriorFrame: 0x9b5b36,
    doorExteriorPanel: 0x7f4a2c,
    hardware: 0x3b342c,
  },
};

/** Dark-theme finish colours for the non-original styles. */
export const openingStyleDarkColors: Readonly<
  Record<Exclude<OpeningStyle, "original">, OpeningStyleColors>
> = {
  farmhouse: {
    windowFrame: 0xdcd6ca,
    doorGlazedFrame: 0xdcd6ca,
    doorSolidFrame: 0xdcd6ca,
    doorPanel: 0xcfc8ba,
    doorExteriorFrame: 0x9a7d5c,
    doorExteriorPanel: 0x9a7d5c,
    hardware: 0x3b342c,
  },
  "modern-barn": openingStyleColors["modern-barn"],
  japandi: openingStyleColors.japandi,
  "mid-century": openingStyleColors["mid-century"],
};

export const openingStyleColorsFor = (
  style: Exclude<OpeningStyle, "original">,
  theme: "light" | "dark",
): OpeningStyleColors =>
  theme === "dark" ? openingStyleDarkColors[style] : openingStyleColors[style];

export type OpeningStyleSurfaceColors = Readonly<{
  wall: number;
  wallTop: number;
  timberFloor: number;
  stoneTile: number;
  plinth: number;
}>;

export type OpeningStyleSurfaceRoughness = Readonly<{
  wall: number;
  timberFloor: number;
  stoneTile: number;
  plinth: number;
}>;

/** Natural architectural material colours for the non-original styles; Original follows the theme palette. */
export const openingStyleSurfaceColors: Readonly<
  Record<
    Exclude<OpeningStyle, "original">,
    Readonly<Record<"light" | "dark", OpeningStyleSurfaceColors>>
  >
> = {
  farmhouse: {
    light: {
      wall: 0xf6f2ea,
      wallTop: 0xeae3d6,
      timberFloor: 0xd8be9a,
      stoneTile: 0xe5dec9,
      plinth: 0xc7bca8,
    },
    dark: {
      wall: 0x35322d,
      wallTop: 0x423e37,
      timberFloor: 0x6e5b46,
      stoneTile: 0x555046,
      plinth: 0x45413a,
    },
  },
  "modern-barn": {
    light: {
      wall: 0xeae8e3,
      wallTop: 0xd6d4ce,
      timberFloor: 0xb9a389,
      stoneTile: 0xc9ccc8,
      plinth: 0x6d7175,
    },
    dark: {
      wall: 0x2e3033,
      wallTop: 0x3c3f43,
      timberFloor: 0x5c4f42,
      stoneTile: 0x45484b,
      plinth: 0x34373b,
    },
  },
  japandi: {
    light: {
      wall: 0xede5d7,
      wallTop: 0xdfd5c3,
      timberFloor: 0xdec9a8,
      stoneTile: 0xdbd3c5,
      plinth: 0xc4b8a5,
    },
    dark: {
      wall: 0x34302a,
      wallTop: 0x423c34,
      timberFloor: 0x73644e,
      stoneTile: 0x4f4b43,
      plinth: 0x443f38,
    },
  },
  "mid-century": {
    light: {
      wall: 0xf4efe6,
      wallTop: 0xe3dacb,
      timberFloor: 0xb8845a,
      stoneTile: 0xdfc8af,
      plinth: 0xc6b49d,
    },
    dark: {
      wall: 0x322f2b,
      wallTop: 0x403a33,
      timberFloor: 0x5f432e,
      stoneTile: 0x594a3d,
      plinth: 0x473f36,
    },
  },
};

/** Theme-independent material roughness per natural surface. */
export const openingStyleSurfaceRoughness: Readonly<
  Record<Exclude<OpeningStyle, "original">, OpeningStyleSurfaceRoughness>
> = {
  farmhouse: {
    wall: 0.94,
    timberFloor: 0.74,
    stoneTile: 0.66,
    plinth: 0.86,
  },
  "modern-barn": {
    wall: 0.88,
    timberFloor: 0.78,
    stoneTile: 0.56,
    plinth: 0.54,
  },
  japandi: {
    wall: 0.95,
    timberFloor: 0.76,
    stoneTile: 0.7,
    plinth: 0.88,
  },
  "mid-century": {
    wall: 0.92,
    timberFloor: 0.64,
    stoneTile: 0.68,
    plinth: 0.84,
  },
};

export const openingStyleSurfaceColorsFor = (
  style: Exclude<OpeningStyle, "original">,
  theme: "light" | "dark",
): OpeningStyleSurfaceColors => openingStyleSurfaceColors[style][theme];
