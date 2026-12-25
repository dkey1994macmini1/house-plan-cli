export {
  planPathSet,
  projectIdentityFor,
  projectPathSetFor,
  projectViewFor,
} from "./domain.js";
export {
  type AddProjectInput,
  type ProjectChanges,
  type ProjectEntry,
  type ProjectIdentity,
  type ProjectPathSet,
  ProjectsError,
  type ProjectsErrorType,
  type ProjectWatcherDraft,
} from "./model.js";
export {
  addProjectOnDisk,
  listProjectsView,
  type ProjectListField,
  parseProjectListFields,
  removeProjectOnDisk,
  resolveProjectPathSetOnDisk,
  setProjectOnDisk,
  showProjectOnDisk,
  useProjectOnDisk,
} from "./service.js";
export { defaultRegistryPath, loadRegistry } from "./store.js";
