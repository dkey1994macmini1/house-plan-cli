import { cardinalDirections, defaultSiteLocation } from "../plan/index.js";
import {
  defaultOpeningStyle,
  openingStyleAliases,
  openingStyles,
} from "../viewer3d/index.js";

export const viewerSiteConfig = {
  defaultSiteLocation: {
    lat: defaultSiteLocation.lat,
    lon: defaultSiteLocation.lon,
    timezone: defaultSiteLocation.timezone,
  },
  cardinalDirections,
};

export const viewerOpeningStyleConfig = {
  defaultStyle: defaultOpeningStyle,
  styles: openingStyles,
  aliases: openingStyleAliases,
};
