import type { Tree } from "@nx/devkit";
import { readJson } from "nx/src/generators/utils/json.js";

// Keep this read independent of the Devkit entry point. Loading it can open
// the nearest workspace database, even when the caller is in a child folder.
export function readOfficialCommandRoot(tree: Tree) {
  const root = readJson(tree, "package.json");
  if (root.name !== "habitat-workspace" || root.private !== true) {
    throw new Error("Official commands require the Habitat repository.");
  }
  return root;
}
