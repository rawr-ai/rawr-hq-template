import { type Client, contract, createClient } from "@habitat-ai/catalog-service/client";
import { runHabitatProcess } from "../cli.js";
import { localCatalogDeps } from "../runtime/profiles/local.js";
import { runtimeSources } from "../runtime/sources.js";
import { sourceBundle } from "./oclif.js";

/** Inputs fixed by one Habitat process activation. */
export type ExecuteHabitatOptions = Readonly<{
  appRoot: string;
  workspaceRoot: string;
  args?: readonly string[];
  development?: boolean;
}>;

/** Run one app-selected process; the native host owns dispatch and finalization. */
export function executeHabitat(input: ExecuteHabitatOptions): Promise<unknown> {
  return runHabitatProcess({
    ...input,
    sources: () => runtimeSources(input.appRoot, input.workspaceRoot),
    sourceBundle,
    terminal: true,
  });
}

/** A bounded native invocation returns only validated data, never an escaped managed client. */
export async function resolveCatalogForWorkspace(
  input: Omit<ExecuteHabitatOptions, "args">,
  { placement = false } = {}
): Promise<Awaited<ReturnType<Client["catalog"]["resolve"]>>> {
  const value = await invoke(input, placement ? ["resolve", "--placement"] : ["resolve"]);
  const schemas = contract.catalog.resolve["~orpc"].outputSchemas;
  if (schemas?.length !== 1 || schemas[0] === undefined)
    throw new TypeError("Catalog resolve must declare its output schema.");
  const result = await schemas[0]["~standard"].validate(value);
  if (result.issues !== undefined)
    throw new TypeError("Native catalog invocation returned an invalid result.");
  return result.value;
}

/** Observe all requested selections in one local Catalog request without command discovery. */
export async function observeCatalogForWorkspace(
  input: Pick<ExecuteHabitatOptions, "appRoot" | "workspaceRoot">,
  selections: Parameters<Client["catalog"]["observe"]>[0]
) {
  const { memory } = runtimeSources(input.appRoot, input.workspaceRoot);
  const client = createClient({
    scope: memory["habitat.catalog.scope"],
    config: memory["habitat.catalog.config"],
    deps: await localCatalogDeps(memory),
  });
  return client.catalog.observe(selections);
}

/** The same catalog command as a focused check, without routing terminal output back into Nx. */
export async function checkOwnerForWorkspace(
  input: Omit<ExecuteHabitatOptions, "args">,
  owner: string
): Promise<Awaited<ReturnType<Client["catalog"]["check"]>>> {
  const value = await invoke(input, ["check", "--owner", owner]);
  const schemas = contract.catalog.check["~orpc"].outputSchemas;
  if (schemas?.length !== 1 || schemas[0] === undefined)
    throw new TypeError("Catalog check must declare its output schema.");
  const result = await schemas[0]["~standard"].validate(value);
  if (result.issues !== undefined)
    throw new TypeError("Native catalog check returned an invalid result.");
  return result.value;
}

function invoke(input: Omit<ExecuteHabitatOptions, "args">, args: readonly string[]) {
  return runHabitatProcess({
    ...input,
    args,
    sources: () => runtimeSources(input.appRoot, input.workspaceRoot),
    sourceBundle,
    terminal: false,
  });
}
