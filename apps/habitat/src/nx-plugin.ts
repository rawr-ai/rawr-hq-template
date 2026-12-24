import { createHabitatNxPlugin } from "./nx/projection.js";
import { readCatalog, runtimeInputs } from "./nx/workspace.js";

/** Native Nx project inference backed by the public Habitat SDK. */
export const { createNodes } = createHabitatNxPlugin({
  resolveForWorkspace: readCatalog,
  runtimeInputs,
});
