import { isDeepStrictEqual } from "node:util";

import {
  getProjects,
  joinPathFragments,
  logger,
  type ProjectConfiguration,
  readJson,
  type TargetConfiguration,
  type Tree,
  writeJson,
} from "@nx/devkit";
import { parse as parseToml } from "smol-toml";

import { installedGeneratorVersions } from "../product-version.js";
import { effectDiagnosticsEnabled } from "./repository-preset.js";

const target = "diagnostics:effect";
// Keep this edge local. A different workspace package can infer a target of
// the same name from a script or plugin without enrolling in these checks.
const projectCheck = { executor: "nx:noop", dependsOn: ["...", target] };
const examples = new Map([
  ["apps/greeting", { name: "@example/greeting-app", blueprint: "app", versions: [2] }],
  [
    "plugins/cli/topics/greeting",
    { name: "@example/greeting-topic", blueprint: "plugin-cli-topic", versions: [2] },
  ],
  ["resources/words", { name: "@example/words", blueprint: "resource", versions: [3] }],
]);
const providerInputs = ["{workspaceRoot}/resources/words/providers/**/*.ts"];

interface EditorConfig {
  compilerOptions: { rootDir: string };
  include: string[];
}

interface BuildConfig {
  compilerOptions: Record<string, unknown>;
  include?: string[];
}

interface GeneratedManifest {
  name: string;
  private: boolean;
  type: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  exports?: Record<string, unknown>;
  nx?: { targets?: Record<string, TargetConfiguration> };
}

function diagnosticsTarget(includeProviders: boolean): TargetConfiguration {
  return includeProviders ? { inputs: ["...", "providers"] } : {};
}

/** Enroll a project just generated on this Tree when the repository preset is adopted. */
export function enableGeneratedEffectProject(
  tree: Tree,
  directory: string,
  includeProviders = false
): void {
  if (!effectDiagnosticsEnabled(tree)) return;

  writeProjectDiagnostics(tree, directory, includeProviders);
}

function diagnosticsConfigs(editor: EditorConfig, build: BuildConfig) {
  return {
    editor: {
      ...editor,
      compilerOptions: { ...editor.compilerOptions, rootDir: "." },
      include: editor.include.includes("test") ? editor.include : [...editor.include, "test"],
    },
    build: {
      ...build,
      compilerOptions: { rootDir: editor.compilerOptions.rootDir, ...build.compilerOptions },
      include: build.include ?? editor.include,
    },
  };
}

function writeProjectDiagnostics(tree: Tree, directory: string, includeProviders: boolean): void {
  const projectPath = joinPathFragments(directory, "project.json");
  const editorPath = joinPathFragments(directory, "tsconfig.json");
  const buildPath = joinPathFragments(directory, "tsconfig.build.json");
  const project = readJson<ProjectConfiguration>(tree, projectPath);
  const configs = diagnosticsConfigs(
    readJson<EditorConfig>(tree, editorPath),
    readJson<BuildConfig>(tree, buildPath)
  );

  writeJson(tree, buildPath, configs.build);
  writeJson(tree, editorPath, configs.editor);
  writeJson(tree, projectPath, {
    ...project,
    targets: {
      ...project.targets,
      check: projectCheck,
      [target]: diagnosticsTarget(includeProviders),
    },
  });
}

/** Match generated pins independently of the author's TypeScript and check choices. */
export function migrateGeneratedEffectProjects(tree: Tree, enroll: boolean): boolean {
  let dependenciesChanged = false;
  const { cliVersion: version } = installedGeneratorVersions();
  const previousVersion = "0.24.0";

  for (const { root, name, shape, manifestPath, manifest } of generatedPackages(
    tree,
    (sdk) => sdk === previousVersion || sdk === version
  )) {
    if (enroll) {
      const includeProviders = shape.blueprint === "resource";
      const skip = migrationSkipReason(tree, root, name, manifest, includeProviders);
      if (!skip) writeProjectDiagnostics(tree, root, includeProviders);
      else if (skip !== "already enrolled") {
        logger.warn(`Skipped Effect diagnostics for '${name}' at '${root}'. ${skip}`);
      }
    }

    const sdk = manifest.dependencies?.["@habitat-ai/sdk"];
    const upgradeCli =
      shape.blueprint === "app" && manifest.dependencies?.["@habitat-ai/cli"] === previousVersion;
    if (version === previousVersion || (sdk === version && !upgradeCli)) continue;
    const dependencies = {
      ...manifest.dependencies,
      "@habitat-ai/sdk": version,
      ...(upgradeCli && { "@habitat-ai/cli": version }),
    };
    writeJson(tree, manifestPath, { ...manifest, dependencies });
    dependenciesChanged = true;
  }

  return dependenciesChanged;
}

/** Advance the generated 0.25.0 cohort without editing project configuration. */
export function migrateGeneratedDependencyPins(tree: Tree): boolean {
  const { cliVersion, effectVersion } = installedGeneratorVersions();
  const previousVersion = "0.25.0";
  const previousEffect = "4.2.1";
  let changed = false;

  for (const { shape, manifestPath, manifest } of generatedPackages(
    tree,
    (sdk) => sdk === previousVersion || sdk === cliVersion
  )) {
    const dependencies = { ...manifest.dependencies };
    dependencies["@habitat-ai/sdk"] = cliVersion;
    if (shape.blueprint === "app" && dependencies["@habitat-ai/cli"] === previousVersion) {
      dependencies["@habitat-ai/cli"] = cliVersion;
    }
    if (dependencies.effect === previousEffect) dependencies.effect = effectVersion;
    const next = { ...manifest, dependencies };
    if (manifest.devDependencies?.effect === previousEffect) {
      next.devDependencies = { ...manifest.devDependencies, effect: effectVersion };
    }
    if (isDeepStrictEqual(manifest, next)) continue;
    writeJson(tree, manifestPath, next);
    changed = true;
  }
  return changed;
}

/** Advance the selected release line without revisiting Effect or project checks. */
export function migrateGeneratedHabitatPins(
  tree: Tree,
  previous: "0.26" | "0.27" | "0.28"
): boolean {
  const { cliVersion } = installedGeneratorVersions();
  let changed = false;

  for (const { shape, manifestPath, manifest, sdk } of generatedPackages(
    tree,
    (sdk) =>
      sdk.startsWith(previous + ".") &&
      /^(?:0|[1-9]\d*)$/u.test(sdk.slice(previous.length + 1)) &&
      sdk !== cliVersion
  )) {
    const dependencies = { ...manifest.dependencies };
    dependencies["@habitat-ai/sdk"] = cliVersion;
    if (shape.blueprint === "app" && manifest.dependencies?.["@habitat-ai/cli"] === sdk) {
      dependencies["@habitat-ai/cli"] = cliVersion;
    }
    writeJson(tree, manifestPath, { ...manifest, dependencies });
    changed = true;
  }

  return changed;
}

function* generatedPackages(tree: Tree, matchesSdk: (version: string) => boolean) {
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
    const sdk = manifest.dependencies?.["@habitat-ai/sdk"];
    if (typeof sdk !== "string" || !matchesSdk(sdk)) continue;
    if (!isGeneratedPackage(tree, root, shape, manifest)) continue;
    yield { root, name, shape, manifestPath, manifest, sdk };
  }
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

function migrationSkipReason(
  tree: Tree,
  root: string,
  name: string,
  manifest: GeneratedManifest,
  includeProviders: boolean
): string | undefined {
  const projectPath = joinPathFragments(root, "project.json");
  const override = manifest.nx?.targets;
  if (!tree.isFile(projectPath)) return "Review the missing project.json to enroll it.";
  const project = readJson<ProjectConfiguration>(tree, projectPath);
  const enrolled = project.targets?.[target] !== undefined;
  if (
    project.name !== name ||
    (enrolled &&
      !isDeepStrictEqual(project.targets?.[target], diagnosticsTarget(includeProviders))) ||
    manifest.scripts?.[target] !== undefined ||
    manifest.scripts?.["check:effect"] !== undefined ||
    override?.[target] !== undefined ||
    override?.check !== undefined ||
    !isDeepStrictEqual(project.targets?.check, enrolled ? projectCheck : { executor: "nx:noop" }) ||
    (includeProviders &&
      (override?.typecheck !== undefined ||
        !isDeepStrictEqual(project.targets?.typecheck, { inputs: ["...", "providers"] }) ||
        !isDeepStrictEqual(project.namedInputs?.providers, providerInputs)))
  ) {
    return "Review the customized Nx configuration before enrolling it.";
  }

  if (
    manifest.scripts?.typecheck !== "tsc -p tsconfig.json --noEmit" ||
    !manifest.scripts?.build?.endsWith("tsc -p tsconfig.build.json")
  ) {
    return "Review the customized build or typecheck script before enrolling it.";
  }

  const editorPath = joinPathFragments(root, "tsconfig.json");
  const buildPath = joinPathFragments(root, "tsconfig.build.json");
  const isApp = root === "apps/greeting";
  const isExample =
    examples.has(root) || (root === "services/greeting" && name === "@example/greeting-service");
  const rootDir = isApp || includeProviders ? "." : "src";
  const include = isApp
    ? ["*.ts", "src", "runtime"]
    : includeProviders
      ? ["contract.ts", "providers/**/*.ts"]
      : ["src"];
  const expectedEditor = {
    extends: `${"../".repeat(root.split("/").length)}tsconfig.base.json`,
    compilerOptions: {
      outDir: "dist",
      rootDir,
      noUnusedLocals: true,
      ...(isExample && {
        composite: false,
        incremental: false,
        declarationMap: false,
        emitDeclarationOnly: false,
      }),
      ...(examples.has(root) && { exactOptionalPropertyTypes: true }),
    },
    include,
  };
  const expectedBuild = {
    extends: "./tsconfig.json",
    compilerOptions: { declaration: !isApp, noEmit: false },
  };
  const expected = enrolled
    ? diagnosticsConfigs(expectedEditor, expectedBuild)
    : { editor: expectedEditor, build: expectedBuild };
  try {
    if (
      tree.isFile(editorPath) &&
      isDeepStrictEqual(readJson(tree, editorPath), expected.editor) &&
      tree.isFile(buildPath) &&
      isDeepStrictEqual(readJson(tree, buildPath), expected.build)
    ) {
      return enrolled ? "already enrolled" : undefined;
    }
  } catch {
    // Let the author repair or retain the configuration.
  }

  return "Review the missing or customized TypeScript configuration before enrolling it.";
}
