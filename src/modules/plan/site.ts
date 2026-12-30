/** Plan site settings: orientation of the top (+Y) edge and geographic location. */

export const defaultSiteTopAzimuthDeg = 0;

export const defaultSiteLocation = {
  lat: 52.0,
  lon: 19.5,
  timezone: "Europe/Warsaw",
} as const;

export const cardinalDirections = [
  "N",
  "NE",
  "E",
  "SE",
  "S",
  "SW",
  "W",
  "NW",
] as const;

export type CardinalDirection = (typeof cardinalDirections)[number];

const cardinalDegrees: Readonly<Record<CardinalDirection, number>> = {
  N: 0,
  NE: 45,
  E: 90,
  SE: 135,
  S: 180,
  SW: 225,
  W: 270,
  NW: 315,
};

/** Normalises any finite azimuth into [0, 360). */
export const normalizeTopAzimuthDeg = (degrees: number): number => {
  const normalized = ((degrees % 360) + 360) % 360;
  return normalized === 0 ? 0 : normalized;
};

/**
 * Accepts a numeric degree value (`0..360`) or a cardinal abbreviation
 * (`N`, `NE`, `E`, `SE`, `S`, `SW`, `W`, `NW`, case-insensitive).
 * Returns the normalised azimuth, or `undefined` when the input is invalid.
 */
export const parseTopAzimuthInput = (input: string): number | undefined => {
  const trimmed = input.trim();
  if (trimmed.length === 0) return undefined;
  const cardinal = cardinalDegrees[trimmed.toUpperCase() as CardinalDirection];
  if (cardinal !== undefined) return cardinal;
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 360)
    return undefined;
  return normalizeTopAzimuthDeg(numeric);
};

/** Nearest of the eight compass directions for display. */
export const compassDirectionFor = (degrees: number): CardinalDirection => {
  const normalized = normalizeTopAzimuthDeg(degrees);
  const index = Math.round(normalized / 45) % cardinalDirections.length;
  return cardinalDirections[index] ?? "N";
};

export const isValidIanaTimezone = (value: string): boolean => {
  if (value.trim().length === 0) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};
