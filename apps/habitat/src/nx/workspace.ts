import { resolveCatalogForWorkspace } from "../application.js";
import { cliPackageRoot } from "../product-version.js";
import { GRAPH_INPUT } from "./policy-inputs.js";
import { type HabitatNxBinding, requireCatalog } from "./projection.js";

export function workspaceOptions(workspaceRoot: string) {
  return { appRoot: cliPackageRoot(), workspaceRoot, development: import.meta.url.endsWith(".ts") };
}

export function readCatalog(workspaceRoot: string, options?: { placement?: boolean }) {
  return resolveCatalogForWorkspace(workspaceOptions(workspaceRoot), options);
}

export async function resolveForWorkspace(workspaceRoot: string) {
  return requireCatalog(await readCatalog(workspaceRoot));
}

export const runtimeInputs: HabitatNxBinding["runtimeInputs"] = [
  // The CLI pins its SDK exactly, so the CLI node and lockfile identify the runtime closure.
  { externalDependencies: ["@habitat-ai/cli"] },
  { fileset: "{workspaceRoot}/bun.lock" },
  { fileset: "{workspaceRoot}/package.json" },
  { env: "HABITAT_COMMAND_TIMEOUT_MS" },
  { env: "NX_WORKSPACE_ROOT_PATH" },
  GRAPH_INPUT,
];
