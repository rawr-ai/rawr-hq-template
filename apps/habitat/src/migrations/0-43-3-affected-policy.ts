import { type Tree, writeJson } from "@nx/devkit";

import { readAdoptedPresetPackage } from "../nx/repository-preset.js";
import { habitatConsumerBinding } from "../nx-generators.js";

// Keep the 0.43.2 scheduler fixed even when later presets change their defaults.
const previousScripts = {
  build: "nx run-many -t build",
  check: "bun scripts/habitat/check.mjs",
  ci: "bun scripts/habitat/check.mjs --ci",
  "ci:affected": "nx affected -t build,check,test",
  format: "nx run habitat:format",
  lint: "nx run habitat:lint",
  test: "nx run-many -t test",
  typecheck: "nx run-many -t typecheck",
} as const;

export default function migrateAffectedPolicy(tree: Tree): void {
  const manifest = readAdoptedPresetPackage(tree, habitatConsumerBinding);
  const scripts = manifest?.scripts;
  const included = manifest?.nx?.includedScripts;
  if (!manifest || !scripts || !included) return;
  if (
    Object.entries(previousScripts).some(
      ([name, command]) => scripts[name] !== command || included.includes(name)
    )
  )
    return;

  writeJson(tree, "package.json", {
    ...manifest,
    scripts: { ...scripts, "ci:affected": "nx affected -t build,check,test,check:policy" },
  });
}
