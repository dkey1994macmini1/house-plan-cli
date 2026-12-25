import type { VersionsServicePort } from "../src/modules/comments/index.js";
import {
  listVersionsOnDisk,
  revertVersionOnDisk,
  saveVersionOnDisk,
} from "../src/modules/versions/index.js";

export const versionsServicePort: VersionsServicePort = {
  list: (paths) => listVersionsOnDisk(paths),
  save: (paths, input) => saveVersionOnDisk(paths, input),
  revert: (paths, input) => revertVersionOnDisk(paths, input),
};
