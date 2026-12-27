import { isDeepStrictEqual } from "node:util";
import { getProjects, joinPathFragments, readJson, type Tree, writeJson } from "@nx/devkit";
import { parse as parseToml } from "smol-toml";

import {
  assertBunTools,
  assertHabitatBunConsumer,
  currentToolchainPins,
  readAdoptedPresetPackage,
} from "../nx/repository-preset.js";
import { habitatConsumerBinding } from "../nx-generators.js";
import { installedGeneratorVersions } from "../product-version.js";

const previous = "0.28.2";
const examples = new Map([
  ["apps/greeting", { name: "@example/greeting-app", blueprint: "app", versions: [2] }],
  [
    "plugins/cli/topics/greeting",
    { name: "@example/greeting-topic", blueprint: "plugin-cli-topic", versions: [2] },
  ],
  ["resources/words", { name: "@example/words", blueprint: "resource", versions: [3] }],
]);

interface GeneratedManifest {
  name: string;
  private: boolean;
  type: string;
  dependencies?: Record<string, string>;
  exports?: Record<string, unknown>;
}

export default function migrateGeneratedPins(tree: Tree): string[] | undefined {
  const rootPackage = readAdoptedPresetPackage(tree, habitatConsumerBinding);
  if (!rootPackage) return;
  const { cliVersion } = installedGeneratorVersions();
  const updates = new Map<string, GeneratedManifest>();
  const parents = new Set(["@habitat-ai/cli"]);
  for (const [name, { root, tags }] of getProjects(tree)) {
    const example = examples.get(root);
    const shape =
      example?.name === name
        ? example
        : tags?.includes("type:service") && tags.includes("role:servicepackage")
          ? { name, blueprint: "service", versions: [5, 6, 7] }
          : undefined;
    if (!shape) continue;

    const manifestPath = joinPathFragments(root, "package.json");
    if (!tree.isFile(manifestPath)) continue;
    const manifest = readJson<GeneratedManifest>(tree, manifestPath);
    if (manifest.dependencies?.["@habitat-ai/sdk"] !== previous) continue;
    if (!isGeneratedPackage(tree, root, shape, manifest)) continue;

    const dependencies = { ...manifest.dependencies };
    dependencies["@habitat-ai/sdk"] = cliVersion;
    if (shape.blueprint === "app" && dependencies["@habitat-ai/cli"] === previous) {
      dependencies["@habitat-ai/cli"] = cliVersion;
    }
    parents.add(name);
    updates.set(manifestPath, { ...manifest, dependencies });
  }

  // Native Nx has already upgraded its own tools and the root Habitat package group.
  assertHabitatBunConsumer(tree);
  assertBunTools(
    tree,
    rootPackage,
    {
      ...currentToolchainPins,
      "@habitat-ai/cli": cliVersion,
      "@habitat-ai/sdk": cliVersion,
    },
    true,
    parents
  );
  if (!updates.size) return;
  for (const [path, manifest] of updates) writeJson(tree, path, manifest);
  return ["Run bun install to refresh bun.lock after generated package changes."];
}

function isGeneratedPackage(
  tree: Tree,
  root: string,
  { name, blueprint, versions }: { name: string; blueprint: string; versions: number[] },
  manifest: GeneratedManifest
): boolean {
  if (manifest.name !== name || manifest.private !== true || manifest.type !== "module") {
    return false;
  }
  if (blueprint === "service") {
    if (
      !isDeepStrictEqual(manifest.exports?.["./client"], {
        types: "./dist/client.d.ts",
        default: "./dist/client.js",
      })
    ) {
      return false;
    }
  }

  const text = tree.read(joinPathFragments(root, "habitat.toml"), "utf8");
  if (text === null) return false;
  try {
    const selection = parseToml(text);
    return (
      selection.schemaVersion === 1 &&
      selection.id === name &&
      selection.ownerProject === name &&
      selection.blueprint === blueprint &&
      versions.some((version) => selection.blueprintVersion === version) &&
      typeof selection.roots === "object" &&
      selection.roots !== null &&
      "project" in selection.roots &&
      selection.roots.project === root
    );
  } catch {
    return false;
  }
}
