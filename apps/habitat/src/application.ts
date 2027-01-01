import {
  type Client,
  parseCheckResult,
  parseResolveResult,
} from "@habitat-ai/catalog-service/client";
import { runHabitatProcess } from "../cli.js";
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
  return parseResolveResult(value);
}

/** The same catalog command as a focused check, without routing terminal output back into Nx. */
export async function checkOwnerForWorkspace(
  input: Omit<ExecuteHabitatOptions, "args">,
  owner: string
): Promise<Awaited<ReturnType<Client["catalog"]["check"]>>> {
  const value = await invoke(input, ["check", "--owner", owner]);
  return parseCheckResult(value);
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
