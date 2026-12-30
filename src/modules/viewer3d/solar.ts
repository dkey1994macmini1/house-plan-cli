/**
 * Pure deterministic solar astronomy for the 3D viewer and tests.
 * Uses NOAA/Spencer solar position equations with no runtime dependencies.
 */

const degrees = (radians: number): number => (radians * 180) / Math.PI;
const radians = (degreesValue: number): number =>
  (degreesValue * Math.PI) / 180;
const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));
const mod360 = (value: number): number => ((value % 360) + 360) % 360;

type DateParts = Readonly<{ year: number; month: number; day: number }>;

const parseDateParts = (date: string): DateParts => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match)
    throw new Error(`Invalid solar date '${date}'; expected YYYY-MM-DD`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31)
    throw new Error(`Invalid solar date '${date}'`);
  return { year, month, day };
};

export const isValidSolarDate = (date: unknown): boolean => {
  if (typeof date !== "string") return false;
  try {
    parseDateParts(date);
    return true;
  } catch {
    return false;
  }
};

const julianDayForLocal = (
  date: string,
  minutesOfDay: number,
  timezoneOffsetMinutes: number,
): number => {
  const { year, month, day } = parseDateParts(date);
  const utcMillis =
    Date.UTC(year, month - 1, day, 0, 0, 0) +
    (minutesOfDay - timezoneOffsetMinutes) * 60000;
  return utcMillis / 86400000 + 2440587.5;
};

const solarEphemeris = (
  julianDay: number,
): Readonly<{ declinationRad: number; equationOfTimeMinutes: number }> => {
  const t = (julianDay - 2451545) / 36525;
  const meanLongitude = mod360(280.46646 + t * (36000.76983 + t * 0.0003032));
  const meanAnomalyDeg = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const meanAnomaly = radians(meanAnomalyDeg);
  const equationOfCenter =
    Math.sin(meanAnomaly) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * meanAnomaly) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * meanAnomaly) * 0.000289;
  const trueLongitude = meanLongitude + equationOfCenter;
  const omega = radians(125.04 - 1934.136 * t);
  const apparentLongitude = trueLongitude - 0.00569 - 0.00478 * Math.sin(omega);
  const meanObliquity =
    23 +
    (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = meanObliquity + 0.00256 * Math.cos(omega);
  const declinationRad = Math.asin(
    Math.sin(radians(obliquity)) * Math.sin(radians(apparentLongitude)),
  );
  const obliquityHalf = Math.tan(radians(obliquity) / 2);
  const y = obliquityHalf * obliquityHalf;
  const meanLongitudeRad = radians(meanLongitude);
  const equationOfTimeMinutes =
    4 *
    degrees(
      y * Math.sin(2 * meanLongitudeRad) -
        2 * eccentricity * Math.sin(meanAnomaly) +
        4 *
          eccentricity *
          y *
          Math.sin(meanAnomaly) *
          Math.cos(2 * meanLongitudeRad) -
        0.5 * y * y * Math.sin(4 * meanLongitudeRad) -
        1.25 * eccentricity * eccentricity * Math.sin(2 * meanAnomaly),
    );
  return { declinationRad, equationOfTimeMinutes };
};

export type SolarPositionInput = Readonly<{
  lat: number;
  lon: number;
  date: string;
  minutesOfDay: number;
  timezoneOffsetMinutes: number;
}>;

export type SolarPosition = Readonly<{
  azimuthDeg: number;
  elevationDeg: number;
  isDaylight: boolean;
}>;

/** Computes sun azimuth (clockwise from North) and elevation for a local clock time. */
export const computeSolarPosition = (
  input: SolarPositionInput,
): SolarPosition => {
  const julianDay = julianDayForLocal(
    input.date,
    input.minutesOfDay,
    input.timezoneOffsetMinutes,
  );
  const { declinationRad, equationOfTimeMinutes } = solarEphemeris(julianDay);
  const latitude = radians(input.lat);
  const localSolarTimeMinutes =
    input.minutesOfDay -
    input.timezoneOffsetMinutes +
    4 * input.lon +
    equationOfTimeMinutes;
  const hourAngleDeg = localSolarTimeMinutes / 4 - 180;
  const hourAngle = radians(hourAngleDeg);
  const sinElevation =
    Math.sin(latitude) * Math.sin(declinationRad) +
    Math.cos(latitude) * Math.cos(declinationRad) * Math.cos(hourAngle);
  const elevationRad = Math.asin(clamp(sinElevation, -1, 1));
  const elevationDeg = degrees(elevationRad);
  const eastComponent = -Math.cos(declinationRad) * Math.sin(hourAngle);
  const northComponent =
    (Math.sin(declinationRad) - Math.sin(elevationRad) * Math.sin(latitude)) /
    Math.cos(latitude);
  const azimuthDeg = mod360(degrees(Math.atan2(eastComponent, northComponent)));
  return {
    azimuthDeg,
    elevationDeg,
    isDaylight: elevationDeg > 0,
  };
};

export type SolarDaySummaryInput = Readonly<{
  lat: number;
  lon: number;
  date: string;
  timezoneOffsetMinutes: number;
}>;

export type SolarPolarState = "normal" | "polar-day" | "polar-night";

export type SolarDaySummary = Readonly<{
  sunriseMinutes: number | null;
  solarNoonMinutes: number;
  sunsetMinutes: number | null;
  dayLengthMinutes: number;
  polarState: SolarPolarState;
}>;

/** Sunrise, solar noon, sunset and day length for one local calendar date. */
export const computeSolarDaySummary = (
  input: SolarDaySummaryInput,
): SolarDaySummary => {
  const noonJulianDay = julianDayForLocal(
    input.date,
    720,
    input.timezoneOffsetMinutes,
  );
  const noonEphemeris = solarEphemeris(noonJulianDay);
  const solarNoonMinutes =
    720 +
    input.timezoneOffsetMinutes -
    4 * input.lon -
    noonEphemeris.equationOfTimeMinutes;
  const transitJulianDay = julianDayForLocal(
    input.date,
    solarNoonMinutes,
    input.timezoneOffsetMinutes,
  );
  const { declinationRad } = solarEphemeris(transitJulianDay);
  const latitude = radians(input.lat);
  const sunriseAltitude = radians(90.833);
  const cosHourAngle =
    (Math.cos(sunriseAltitude) -
      Math.sin(latitude) * Math.sin(declinationRad)) /
    (Math.cos(latitude) * Math.cos(declinationRad));
  if (cosHourAngle > 1) {
    return {
      sunriseMinutes: null,
      solarNoonMinutes,
      sunsetMinutes: null,
      dayLengthMinutes: 0,
      polarState: "polar-night",
    };
  }
  if (cosHourAngle < -1) {
    return {
      sunriseMinutes: null,
      solarNoonMinutes,
      sunsetMinutes: null,
      dayLengthMinutes: 1440,
      polarState: "polar-day",
    };
  }
  const hourAngleDeg = degrees(Math.acos(clamp(cosHourAngle, -1, 1)));
  const sunriseMinutes = solarNoonMinutes - 4 * hourAngleDeg;
  const sunsetMinutes = solarNoonMinutes + 4 * hourAngleDeg;
  return {
    sunriseMinutes,
    solarNoonMinutes,
    sunsetMinutes,
    dayLengthMinutes: 8 * hourAngleDeg,
    polarState: "normal",
  };
};

const offsetMinutesFromFormatter = (
  timezone: string,
  date: string,
): number | undefined => {
  const { year, month, day } = parseDateParts(date);
  const utcMillis = Date.UTC(year, month - 1, day, 12, 0, 0);
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const parts = formatter.formatToParts(new Date(utcMillis));
    const lookup = (type: string): number => {
      const part = parts.find((candidate) => candidate.type === type);
      return part ? Number(part.value) : NaN;
    };
    const localAsUtc = Date.UTC(
      lookup("year"),
      lookup("month") - 1,
      lookup("day"),
      lookup("hour"),
      lookup("minute"),
      lookup("second"),
    );
    if (!Number.isFinite(localAsUtc)) return undefined;
    return Math.round((localAsUtc - utcMillis) / 60000);
  } catch {
    return undefined;
  }
};

/** Standard (non-DST) UTC offset derived from longitude, rounded to the nearest hour. */
export const longitudeStandardOffsetMinutes = (longitudeDeg: number): number =>
  Number.isFinite(longitudeDeg) ? Math.round(longitudeDeg / 15) * 60 : 0;

/**
 * Resolves the UTC offset (minutes east of UTC) for a date in an IANA timezone.
 * When no valid timezone is available, an explicit custom location uses its
 * longitude-derived standard offset; the default Central Poland location falls
 * back to Europe/Warsaw (CET/CEST).
 */
export const resolveTimezoneOffsetMinutes = (
  timezone: string | null | undefined,
  date: string,
  location?: Readonly<{ lon: number; isDefault: boolean }>,
): number => {
  if (
    timezone !== undefined &&
    timezone !== null &&
    timezone.trim().length > 0
  ) {
    const direct = offsetMinutesFromFormatter(timezone, date);
    if (direct !== undefined) return direct;
  }
  if (location !== undefined && !location.isDefault) {
    return longitudeStandardOffsetMinutes(location.lon);
  }
  const fallback = offsetMinutesFromFormatter("Europe/Warsaw", date);
  if (fallback !== undefined) return fallback;
  return location !== undefined
    ? longitudeStandardOffsetMinutes(location.lon)
    : 0;
};

export type SolarDirectionVector3 = Readonly<{
  x: number;
  y: number;
  z: number;
}>;

/**
 * Unit vector pointing from the scene toward the sun in Three.js world space.
 * Plan +X maps to world +X and plan +Y maps to world -Z, so `topAzimuthDeg = 0`
 * puts geographic North at world -Z (top of the plan).
 */
export const solarDirectionVector3 = (input: {
  azimuthDeg: number;
  elevationDeg: number;
  topAzimuthDeg: number;
}): SolarDirectionVector3 => {
  const relativeAzimuth = radians(input.azimuthDeg - input.topAzimuthDeg);
  const elevation = radians(input.elevationDeg);
  const horizontal = Math.cos(elevation);
  return {
    x: horizontal * Math.sin(relativeAzimuth),
    y: Math.sin(elevation),
    z: -horizontal * Math.cos(relativeAzimuth),
  };
};
