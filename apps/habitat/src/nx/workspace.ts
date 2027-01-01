import type { NxJsonConfiguration } from "@nx/devkit";
import { resolveCatalogForWorkspace } from "../application.js";
import { cliPackageRoot } from "../product-version.js";
import { lockInputs } from "./lock-inputs.js";
import { GRAPH_INPUT } from "./policy-inputs.js";
import { type PolicyRuntime, requireCatalog } from "./projection.js";

export function workspaceOptions(workspaceRoot: string) {
  return { appRoot: cliPackageRoot(), workspaceRoot, development: import.meta.url.endsWith(".ts") };
}

export function readCatalog(workspaceRoot: string, options?: { placement?: boolean }) {
  return resolveCatalogForWorkspace(workspaceOptions(workspaceRoot), options);
}

export async function resolveForWorkspace(workspaceRoot: string) {
  return requireCatalog(await readCatalog(workspaceRoot));
}

export function runtimeInputs(root: string, nx: NxJsonConfiguration): PolicyRuntime {
  const { inputs, cache } = lockInputs(root, nx);
  return {
    cache,
    inputs: [
      { externalDependencies: ["@habitat-ai/cli"] },
      ...inputs,
      { fileset: "{workspaceRoot}/bunfig.toml", includeIgnored: true },
      { fileset: "{workspaceRoot}/package.json" },
      { env: "HABITAT_COMMAND_TIMEOUT_MS" },
      { env: "NX_WORKSPACE_ROOT_PATH" },
      GRAPH_INPUT,
    ],
  };
}
