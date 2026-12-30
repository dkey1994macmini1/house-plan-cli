import { describe, expect, it } from "vitest";
import {
  computeSolarDaySummary,
  computeSolarPosition,
  resolveTimezoneOffsetMinutes,
  solarDirectionVector3,
} from "../src/modules/viewer3d/solar.js";

const maxElevationOfDay = (
  lat: number,
  lon: number,
  date: string,
  offset: number,
): Readonly<{ elevationDeg: number; azimuthDeg: number; minutes: number }> => {
  let best = { elevationDeg: -90, azimuthDeg: 0, minutes: 0 };
  for (let minutes = 0; minutes < 1440; minutes += 1) {
    const position = computeSolarPosition({
      lat,
      lon,
      date,
      minutesOfDay: minutes,
      timezoneOffsetMinutes: offset,
    });
    if (position.elevationDeg > best.elevationDeg) {
      best = { ...position, minutes };
    }
  }
  return best;
};

describe("solar astronomy", () => {
  it("matches NOAA noon elevation for Central Poland summer and winter solstices", () => {
    const summer = maxElevationOfDay(52.0, 19.5, "2025-06-21", 120);
    expect(summer.elevationDeg).toBeGreaterThan(60);
    expect(summer.elevationDeg).toBeLessThan(62.5);
    expect(summer.azimuthDeg).toBeCloseTo(180, 0);
    expect(summer.minutes).toBeGreaterThan(730);
    expect(summer.minutes).toBeLessThan(800);

    const winter = maxElevationOfDay(52.0, 19.5, "2025-12-21", 60);
    expect(winter.elevationDeg).toBeGreaterThan(14);
    expect(winter.elevationDeg).toBeLessThan(16.5);
    expect(winter.azimuthDeg).toBeCloseTo(180, 0);
    expect(winter.minutes).toBeGreaterThan(680);
    expect(winter.minutes).toBeLessThan(740);
  });

  it("places morning sun in the east and evening sun in the west", () => {
    const morning = computeSolarPosition({
      lat: 52.0,
      lon: 19.5,
      date: "2025-06-21",
      minutesOfDay: 6 * 60,
      timezoneOffsetMinutes: 120,
    });
    const evening = computeSolarPosition({
      lat: 52.0,
      lon: 19.5,
      date: "2025-06-21",
      minutesOfDay: 19 * 60,
      timezoneOffsetMinutes: 120,
    });
    expect(morning.elevationDeg).toBeGreaterThan(0);
    expect(morning.azimuthDeg).toBeGreaterThan(50);
    expect(morning.azimuthDeg).toBeLessThan(100);
    expect(evening.elevationDeg).toBeGreaterThan(0);
    expect(evening.azimuthDeg).toBeGreaterThan(260);
    expect(evening.azimuthDeg).toBeLessThan(310);
    expect(morning.isDaylight).toBe(true);

    const midnight = computeSolarPosition({
      lat: 52.0,
      lon: 19.5,
      date: "2025-06-21",
      minutesOfDay: 0,
      timezoneOffsetMinutes: 120,
    });
    expect(midnight.elevationDeg).toBeLessThan(0);
    expect(midnight.isDaylight).toBe(false);
  });

  it("computes symmetric sunrise/noon/sunset and realistic day lengths", () => {
    const summer = computeSolarDaySummary({
      lat: 52.0,
      lon: 19.5,
      date: "2025-06-21",
      timezoneOffsetMinutes: 120,
    });
    expect(summer.polarState).toBe("normal");
    expect(summer.dayLengthMinutes).toBeGreaterThan(995);
    expect(summer.dayLengthMinutes).toBeLessThan(1025);
    if (summer.sunriseMinutes === null || summer.sunsetMinutes === null)
      throw new Error("Expected normal sunrise and sunset");
    expect(summer.solarNoonMinutes - summer.sunriseMinutes).toBeCloseTo(
      summer.sunsetMinutes - summer.solarNoonMinutes,
      6,
    );

    const winter = computeSolarDaySummary({
      lat: 52.0,
      lon: 19.5,
      date: "2025-12-21",
      timezoneOffsetMinutes: 60,
    });
    expect(winter.polarState).toBe("normal");
    expect(winter.dayLengthMinutes).toBeGreaterThan(450);
    expect(winter.dayLengthMinutes).toBeLessThan(485);
  });

  it("reports polar day and polar night", () => {
    const polarDay = computeSolarDaySummary({
      lat: 80,
      lon: 15,
      date: "2025-06-21",
      timezoneOffsetMinutes: 120,
    });
    expect(polarDay.polarState).toBe("polar-day");
    expect(polarDay.dayLengthMinutes).toBe(1440);
    expect(polarDay.sunriseMinutes).toBeNull();
    expect(polarDay.sunsetMinutes).toBeNull();

    const polarNight = computeSolarDaySummary({
      lat: 80,
      lon: 15,
      date: "2025-12-21",
      timezoneOffsetMinutes: 60,
    });
    expect(polarNight.polarState).toBe("polar-night");
    expect(polarNight.dayLengthMinutes).toBe(0);
    expect(polarNight.sunriseMinutes).toBeNull();
  });

  it("resolves IANA timezone offsets across DST and falls back safely", () => {
    expect(resolveTimezoneOffsetMinutes("Europe/Warsaw", "2025-06-21")).toBe(
      120,
    );
    expect(resolveTimezoneOffsetMinutes("Europe/Warsaw", "2025-12-21")).toBe(
      60,
    );
    expect(resolveTimezoneOffsetMinutes("America/New_York", "2025-06-21")).toBe(
      -240,
    );
    expect(resolveTimezoneOffsetMinutes("Not/AZone", "2025-06-21")).toBe(120);
    expect(resolveTimezoneOffsetMinutes(undefined, "2025-12-21")).toBe(60);
  });

  it("derives longitude offsets for custom locations without a timezone", () => {
    expect(
      resolveTimezoneOffsetMinutes(undefined, "2025-06-21", {
        lon: -74,
        isDefault: false,
      }),
    ).toBe(-300);
    expect(
      resolveTimezoneOffsetMinutes(undefined, "2025-06-21", {
        lon: 19.5,
        isDefault: true,
      }),
    ).toBe(120);
    const newYorkNoon = computeSolarDaySummary({
      lat: 40.7,
      lon: -74,
      date: "2025-06-21",
      timezoneOffsetMinutes: -300,
    });
    expect(newYorkNoon.solarNoonMinutes).toBeGreaterThan(700);
    expect(newYorkNoon.solarNoonMinutes).toBeLessThan(740);
  });
});

describe("solarDirectionVector3", () => {
  const cardinals: readonly Readonly<{ azimuth: number; label: string }>[] = [
    { azimuth: 0, label: "N" },
    { azimuth: 90, label: "E" },
    { azimuth: 180, label: "S" },
    { azimuth: 270, label: "W" },
  ];
  const expectedByTop: Readonly<
    Record<
      number,
      Readonly<Record<string, Readonly<{ x: number; y: number; z: number }>>>
    >
  > = {
    0: {
      N: { x: 0, y: 0, z: -1 },
      E: { x: 1, y: 0, z: 0 },
      S: { x: 0, y: 0, z: 1 },
      W: { x: -1, y: 0, z: 0 },
    },
    90: {
      N: { x: -1, y: 0, z: 0 },
      E: { x: 0, y: 0, z: -1 },
      S: { x: 1, y: 0, z: 0 },
      W: { x: 0, y: 0, z: 1 },
    },
    180: {
      N: { x: 0, y: 0, z: 1 },
      E: { x: -1, y: 0, z: 0 },
      S: { x: 0, y: 0, z: -1 },
      W: { x: 1, y: 0, z: 0 },
    },
    270: {
      N: { x: 1, y: 0, z: 0 },
      E: { x: 0, y: 0, z: 1 },
      S: { x: -1, y: 0, z: 0 },
      W: { x: 0, y: 0, z: -1 },
    },
  };

  it("maps cardinal compass directions across topAzimuthDeg 0/90/180/270", () => {
    for (const topAzimuthDeg of [0, 90, 180, 270]) {
      for (const cardinal of cardinals) {
        const vector = solarDirectionVector3({
          azimuthDeg: cardinal.azimuth,
          elevationDeg: 0,
          topAzimuthDeg,
        });
        const expected = expectedByTop[topAzimuthDeg]?.[cardinal.label];
        if (!expected) throw new Error("Missing expected direction");
        expect(
          vector.x,
          `top ${topAzimuthDeg} ${cardinal.label} x`,
        ).toBeCloseTo(expected.x, 10);
        expect(
          vector.y,
          `top ${topAzimuthDeg} ${cardinal.label} y`,
        ).toBeCloseTo(expected.y, 10);
        expect(
          vector.z,
          `top ${topAzimuthDeg} ${cardinal.label} z`,
        ).toBeCloseTo(expected.z, 10);
      }
    }
  });

  it("places the zenith straight up and returns unit vectors at any elevation", () => {
    const zenith = solarDirectionVector3({
      azimuthDeg: 123,
      elevationDeg: 90,
      topAzimuthDeg: 135,
    });
    expect(zenith.x).toBeCloseTo(0, 10);
    expect(zenith.y).toBeCloseTo(1, 10);
    expect(zenith.z).toBeCloseTo(0, 10);
    for (const topAzimuthDeg of [0, 37, 135, 270]) {
      for (const elevationDeg of [5, 30, 61.5]) {
        const vector = solarDirectionVector3({
          azimuthDeg: 210,
          elevationDeg,
          topAzimuthDeg,
        });
        expect(Math.hypot(vector.x, vector.y, vector.z)).toBeCloseTo(1, 10);
        expect(vector.y).toBeCloseTo(
          Math.sin((elevationDeg * Math.PI) / 180),
          10,
        );
      }
    }
  });
});
