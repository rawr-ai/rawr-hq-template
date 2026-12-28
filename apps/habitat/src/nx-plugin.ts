import { createHabitatNxPlugin } from "./nx/projection.js";
import { readCatalog, runtimeInputs } from "./nx/workspace.js";

export { preTasksExecution } from "./nx/policy-inputs.js";

/** Native Nx project inference backed by the public Habitat SDK. */
export const { createNodes } = createHabitatNxPlugin({
  resolveForWorkspace: readCatalog,
  runtimeInputs,
});
