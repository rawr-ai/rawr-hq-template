import {
  joinPathFragments,
  type ProjectConfiguration,
  readJson,
  type TargetConfiguration,
  type Tree,
  writeJson,
} from "@nx/devkit";

import { effectDiagnosticsEnabled } from "./repository-preset.js";

const target = "diagnostics:effect";
// Keep this edge local. A different workspace package can infer a target of
// the same name from a script or plugin without enrolling in these checks.
const projectCheck = { executor: "nx:noop", dependsOn: ["...", target] };

interface EditorConfig {
  compilerOptions: { rootDir: string };
  include: string[];
}

interface BuildConfig {
  compilerOptions: Record<string, unknown>;
  include?: string[];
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
