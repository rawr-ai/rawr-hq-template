import type { Tree } from "@nx/devkit";

import { migrateGeneratedDependencyPins } from "../nx/effect-projects.js";
import { readAdoptedPresetPackage } from "../nx/repository-preset.js";
import { habitatConsumerBinding } from "../nx-generators.js";

export default function migrateGeneratedPins(tree: Tree): string[] | undefined {
  if (!readAdoptedPresetPackage(tree, habitatConsumerBinding)) return;
  if (migrateGeneratedDependencyPins(tree)) {
    return ["Run bun install to refresh bun.lock after workspace or package changes."];
  }
}
