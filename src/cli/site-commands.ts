import { Command, Options } from "@effect/cli";
import { Effect, Option } from "effect";
import {
  apply,
  isValidIanaTimezone,
  type Operation,
  parseTopAzimuthInput,
  surveyPlan,
} from "../modules/plan/index.js";
import { CommandError, commandErrorFrom, fail } from "./errors.js";
import { revisionFlag } from "./flags.js";
import { loadPlanFromDisk, savePlanToDisk, writeSuccess } from "./io.js";
import { planSourceOptions, resolvePlanPath } from "./sources.js";

const siteSetHandler = ({
  plan: planOpt,
  project,
  registry,
  expectedRevision,
  topAzimuth,
  lat,
  lon,
  location,
  timezone,
}: {
  readonly plan: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly expectedRevision: Option.Option<number>;
  readonly topAzimuth: Option.Option<string>;
  readonly lat: Option.Option<string>;
  readonly lon: Option.Option<string>;
  readonly location: Option.Option<string>;
  readonly timezone: Option.Option<string>;
}) =>
  Effect.gen(function* () {
    if (Option.isNone(expectedRevision)) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "site set requires --expected-revision",
          hint: "Pass the current plan revision.",
          exit: 2,
        }),
      );
      return;
    }
    const operations: Operation[] = [];
    let parsedAzimuth: number | undefined;
    if (Option.isSome(topAzimuth)) {
      parsedAzimuth = parseTopAzimuthInput(topAzimuth.value);
      if (parsedAzimuth === undefined) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `Invalid --top-azimuth '${topAzimuth.value}'`,
            hint: "Pass degrees in [0, 360] or one of N, NE, E, SE, S, SW, W, NW.",
            exit: 2,
          }),
        );
        return;
      }
      operations.push({
        kind: "site.orientation.set",
        topAzimuthDeg: parsedAzimuth,
      });
    }
    const hasLat = Option.isSome(lat);
    const hasLon = Option.isSome(lon);
    if (hasLat !== hasLon) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "--lat and --lon must be provided together",
          hint: "Pass both geographic coordinates in degrees.",
          exit: 2,
        }),
      );
      return;
    }
    if ((Option.isSome(location) || Option.isSome(timezone)) && !hasLat) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "--location and --timezone require --lat and --lon",
          hint: "Pass --lat LAT --lon LON together with --location/--timezone.",
          exit: 2,
        }),
      );
      return;
    }
    if (hasLat && hasLon) {
      const parsedLat =
        lat.value.trim().length === 0 ? Number.NaN : Number(lat.value);
      const parsedLon =
        lon.value.trim().length === 0 ? Number.NaN : Number(lon.value);
      if (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `Invalid --lat '${lat.value}'`,
            hint: "Pass a latitude in [-90, 90].",
            exit: 2,
          }),
        );
        return;
      }
      if (!Number.isFinite(parsedLon) || parsedLon < -180 || parsedLon > 180) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `Invalid --lon '${lon.value}'`,
            hint: "Pass a longitude in [-180, 180].",
            exit: 2,
          }),
        );
        return;
      }
      if (Option.isSome(location) && location.value.trim().length === 0) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: "--location must be non-empty",
            hint: "Pass a non-empty location label or omit --location.",
            exit: 2,
          }),
        );
        return;
      }
      if (Option.isSome(timezone) && !isValidIanaTimezone(timezone.value)) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `Invalid --timezone '${timezone.value}'`,
            hint: "Pass a valid IANA timezone such as Europe/Warsaw.",
            exit: 2,
          }),
        );
        return;
      }
      operations.push({
        kind: "site.location.set",
        lat: parsedLat,
        lon: parsedLon,
        ...(Option.isSome(location) ? { label: location.value } : {}),
        ...(Option.isSome(timezone) ? { timezone: timezone.value } : {}),
      });
    }
    if (operations.length === 0) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "site set requires at least one change",
          hint: "Pass --top-azimuth and/or --lat with --lon.",
          exit: 2,
        }),
      );
      return;
    }
    const planPath = yield* resolvePlanPath({
      plan: planOpt,
      project,
      registry,
    });
    const plan = yield* loadPlanFromDisk(planPath);
    const result = apply(plan, expectedRevision.value, operations);
    if ("ok" in result) {
      yield* fail(commandErrorFrom(result.error));
      return;
    }
    yield* savePlanToDisk(planPath, result);
    yield* writeSuccess(
      "plan.site_updated",
      { path: planPath, plan: result, survey: surveyPlan(result) },
      result.revision,
    );
  });

const siteSetCommand = Command.make(
  "set",
  {
    ...planSourceOptions,
    expectedRevision: revisionFlag,
    topAzimuth: Options.text("top-azimuth").pipe(Options.optional),
    lat: Options.text("lat").pipe(Options.optional),
    lon: Options.text("lon").pipe(Options.optional),
    location: Options.text("location").pipe(Options.optional),
    timezone: Options.text("timezone").pipe(Options.optional),
  },
  siteSetHandler,
).pipe(
  Command.withDescription(
    "Set plan orientation (--top-azimuth degrees in [0, 360] or N/NE/E/SE/S/SW/W/NW) and/or site geographic location (--lat/--lon with optional --location label and --timezone IANA) transactionally with --expected-revision. Accepts --plan FILE or --project SLUG [--registry FILE].\n\nExamples:\n  house-plan site set --plan plan.houseplan.json --expected-revision 1 --top-azimuth SE\n  house-plan site set --plan plan.houseplan.json --expected-revision 2 --lat 52.2297 --lon 21.0122 --location Warsaw --timezone Europe/Warsaw",
  ),
);

export const siteCommand = Command.make("site").pipe(
  Command.withDescription(
    "Configure plan-level site settings: top-of-plan orientation (topAzimuthDeg) and geographic location for solar lighting.",
  ),
  Command.withSubcommands([siteSetCommand]),
);
