/** Selectable 3D window and door appearance presets. */
export const openingStyles = [
  "original",
  "farmhouse",
  "modern-barn",
  "japandi",
  "mid-century",
] as const;

export type OpeningStyle = (typeof openingStyles)[number];

export const defaultOpeningStyle: OpeningStyle = "original";

export const openingStyleLabels: Readonly<Record<OpeningStyle, string>> = {
  original: "Original",
  farmhouse: "Modern Farmhouse",
  "modern-barn": "Modern Barn",
  japandi: "Japandi",
  "mid-century": "Mid-Century",
};

export const openingStyleDescriptions: Readonly<Record<OpeningStyle, string>> =
  {
    original: "Default light wood",
    farmhouse: "Warm cream · linen plaster & oak",
    "modern-barn": "Anthracite · mineral & brushed oak",
    japandi: "Pale ash · sand limewash",
    "mid-century": "Warm teak · walnut & travertine",
  };

export type OpeningStyleSwatchColors = Readonly<{
  light: string;
  dark: string;
}>;

export const openingStyleSwatches: Readonly<
  Record<OpeningStyle, OpeningStyleSwatchColors>
> = {
  original: {
    light: "linear-gradient(135deg,#8f5e38 0 50%,#b47d4f 50% 100%)",
    dark: "linear-gradient(135deg,#9a6842 0 50%,#c0885a 50% 100%)",
  },
  farmhouse: {
    light: "linear-gradient(135deg,#f2ede3 0 55%,#c5a47e 55% 100%)",
    dark: "linear-gradient(135deg,#dcd6ca 0 55%,#9a7d5c 55% 100%)",
  },
  "modern-barn": { light: "#2a2e33", dark: "#383d43" },
  japandi: { light: "#d6be9b", dark: "#c9b08c" },
  "mid-century": { light: "#9b5b36", dark: "#ad6a42" },
};

/** Legacy persisted style ids mapped to their current catalog id. */
export const openingStyleAliases: Readonly<Record<string, OpeningStyle>> = {
  "soft-classic": "farmhouse",
};

export const isOpeningStyle = (value: unknown): value is OpeningStyle =>
  typeof value === "string" &&
  (openingStyles as readonly string[]).includes(value);

export const normalizeOpeningStyle = (
  value: unknown,
): OpeningStyle | undefined => {
  if (typeof value !== "string") return undefined;
  if (isOpeningStyle(value)) return value;
  return Object.hasOwn(openingStyleAliases, value)
    ? openingStyleAliases[value]
    : undefined;
};
