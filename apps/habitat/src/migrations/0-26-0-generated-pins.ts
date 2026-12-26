import type { Tree } from "@nx/devkit";

import {
  migrateGeneratedHabitatPins as advancePins,
  migrateGeneratedDependencyPins,
} from "../nx/effect-projects.js";
import { readAdoptedPresetPackage } from "../nx/repository-preset.js";
import { habitatConsumerBinding } from "../nx-generators.js";

export default function migrateGeneratedPins(tree: Tree): string[] | undefined {
  return migrateAdoptedPins(tree, migrateGeneratedDependencyPins);
}

export function migrateGeneratedHabitatPins(tree: Tree): string[] | undefined {
  return migrateAdoptedPins(tree, (tree) => advancePins(tree, "0.26"));
}

export function migrateGeneratedHabitat27Pins(tree: Tree): string[] | undefined {
  return migrateAdoptedPins(tree, (tree) => advancePins(tree, "0.27"));
}

export function migrateGeneratedHabitat28Pins(tree: Tree): string[] | undefined {
  return migrateAdoptedPins(tree, (tree) => advancePins(tree, "0.28"));
}

function migrateAdoptedPins(tree: Tree, migrate: (tree: Tree) => boolean): string[] | undefined {
  if (!readAdoptedPresetPackage(tree, habitatConsumerBinding)) return;
  if (migrate(tree)) {
    return ["Run bun install to refresh bun.lock after workspace or package changes."];
  }
}
