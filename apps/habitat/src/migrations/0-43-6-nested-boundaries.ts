import { isDeepStrictEqual } from "node:util";
import { type NxJsonConfiguration, parseJson, type Tree } from "@nx/devkit";
import { applyEdits, modify } from "jsonc-parser";
import {
  nestedBoundaryInput,
  preservesCheckInputs,
  readAdoptedPresetPackage,
} from "../nx/repository-preset.js";
import { habitatConsumerBinding } from "../nx-generators.js";

const target = "check:boundaries";
const eslint = "@nx/eslint/plugin";
// Match the inputs added by 0.43.5 even after later presets change.
const previousInputs = [
  "{workspaceRoot}/bun.lock",
  { env: "NX_CACHE_PROJECT_GRAPH" },
  { env: "NX_WORKSPACE_DATA_DIRECTORY" },
];

export default function migrateNestedBoundaries(tree: Tree): void {
  const text = tree.read("nx.json", "utf8");
  if (!text) return;
  // Read the local declaration. readNxJson also resolves inherited defaults.
  const nx = parseJson<NxJsonConfiguration>(text);
  // Nx selects executor defaults per target. Only the named preset default belongs to us.
  const boundary = nx.targetDefaults?.[target];
  if (
    !Array.isArray(nx.plugins) ||
    !boundary ||
    Array.isArray(boundary) ||
    Object.keys(boundary).some((key) => key !== "inputs" && key !== "cache") ||
    (boundary.cache !== undefined && typeof boundary.cache !== "boolean") ||
    !Array.isArray(boundary.inputs)
  )
    return;

  const { inputs } = boundary;
  const has = (value: unknown) => inputs.some((input) => isDeepStrictEqual(input, value));
  const plugins = nx.plugins.filter((entry) =>
    typeof entry === "string" ? entry === eslint : entry?.plugin === eslint
  );
  if (
    has(nestedBoundaryInput) ||
    !previousInputs.every(has) ||
    !preservesCheckInputs(["..."], inputs, nx.namedInputs) ||
    !isDeepStrictEqual(plugins, [{ plugin: eslint, options: { targetName: target } }]) ||
    !readAdoptedPresetPackage(tree, habitatConsumerBinding)
  )
    return;

  const path = ["targetDefaults", target, "inputs", -1];
  tree.write("nx.json", applyEdits(text, modify(text, path, nestedBoundaryInput, {})));
}
