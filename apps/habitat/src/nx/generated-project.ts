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

/** Set up a newly generated package before the workspace schedules its checks. */
export function configureGeneratedProject(
  tree: Tree,
  directory: string,
  includeProviders = false
): void {
  const editorPath = joinPathFragments(directory, "tsconfig.json");
  const config = readJson<EditorConfig>(tree, editorPath);
  // Nx schedules these packages independently. Inherited project-reference
  // settings can emit build metadata in a closed root or suppress client JS.
  const editor = {
    ...config,
    compilerOptions: {
      ...config.compilerOptions,
      composite: false,
      incremental: false,
      emitDeclarationOnly: false,
      // Only library builds emit declarations. Even with --noEmit, enabling
      // them here checks the portability of helpers used only in tests.
      declaration: false,
      declarationMap: false,
      declarationDir: null,
      mapRoot: null,
    },
  };
  if (!effectDiagnosticsEnabled(tree)) {
    writeJson(tree, editorPath, editor);
    return;
  }

  const projectPath = joinPathFragments(directory, "project.json");
  const buildPath = joinPathFragments(directory, "tsconfig.build.json");
  const project = readJson<ProjectConfiguration>(tree, projectPath);
  const configs = diagnosticsConfigs(editor, readJson<BuildConfig>(tree, buildPath));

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
