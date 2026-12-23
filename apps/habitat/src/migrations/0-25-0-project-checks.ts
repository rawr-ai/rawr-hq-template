import type { Tree } from "@nx/devkit";

import { migrateGeneratedEffectProjects } from "../nx/effect-projects.js";
import { upgradePresetChecks } from "../nx/repository-preset.js";
import { habitatConsumerBinding } from "../nx-generators.js";

/** The CLI also runs in workspaces that never adopted the Habitat preset. */
export default function migrateProjectChecks(tree: Tree): string[] | undefined {
  const preset = upgradePresetChecks(tree, habitatConsumerBinding);
  if (!preset) return;
  const projectChanged = migrateGeneratedEffectProjects(tree, preset.enroll);
  // Nx installs changed root dependencies. Its migration runner takes next steps
  // for changes it cannot detect, including workspaces and child manifests.
  if (!preset.addedCompiler && (preset.packageChanged || projectChanged)) {
    return ["Run bun install to refresh bun.lock after workspace or package changes."];
  }
}
