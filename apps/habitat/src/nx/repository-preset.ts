import { isDeepStrictEqual } from "node:util";

import {
  getProjects,
  joinPathFragments,
  logger,
  type NxJsonConfiguration,
  type PluginConfiguration,
  type ProjectGraphProjectNode,
  readJson,
  readNxJson,
  type Tree,
  updateNxJson,
  writeJson,
} from "@nx/devkit";
import { resolveApplicableTargetDefaults } from "nx/src/project-graph/utils/project-configuration/target-defaults.js";
import semver from "semver";
import { type Static, Type } from "typebox";
import { Validator } from "typebox/schema";

import { assertExistingPaths } from "../generators/verified-writes.js";
import { assertAddedWorkspaceNames } from "./bun-workspaces.js";
import { workspaceCheckCaller as caller } from "./check-caller.js";
import { type HabitatConsumerBinding, planHabitatNxRegistration } from "./initialization.js";

import { emptyPolicy, policyFile, readPolicy, reviewCommand } from "./required-policy.js";

const callerPath = "scripts/habitat/check.mjs";
const previousCheck = "nx run-many -t check";
const previousCI = "nx run-many -t build,check,test";
const PACKAGE_PATH = "package.json";
const HABITAT_PROJECT_PATH = "scripts/habitat/project.json";
const TYPESCRIPT_CONFIG_PATH = "tsconfig.base.json";
const ALTERNATE_PACKAGE_MANAGER_PATHS = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
] as const;
export const DEFAULT_BUN_VERSION = "1.5.0";
const LEGACY_BUN_VERSION = "1.3.14";
const ADMITTED_BUN_VERSIONS = [LEGACY_BUN_VERSION, "1.4.5", DEFAULT_BUN_VERSION];
const BIOME_VERSION = "2.5.15";
const PREVIOUS_BIOME_VERSION = "2.5.3";
const ESLINT_VERSION = "10.17.0";
const PREVIOUS_ESLINT_VERSION = "10.0.3";
const NX_VERSION = "24.2.1";
const PREVIOUS_NX_VERSION = "24.1.1";
const LEGACY_NX_VERSION = "23.1.1";
const TYPESCRIPT_ESLINT_PARSER_VERSION = "8.76.0";
const PREVIOUS_TYPESCRIPT_ESLINT_PARSER_VERSION = "8.66.0";
const NODE_TYPES_VERSION = "24.19.5";
const PREVIOUS_NODE_TYPES_VERSION = "24.13.3";
const EFFECT_COMPILER_VERSION = "0.79.0";
const effectTools = { "@effect/tsgo": EFFECT_COMPILER_VERSION };
const EFFECT_PLUGIN = "@effect/language-service";
const EFFECT_TARGET = "diagnostics:effect";

const RootPackageSchema = Type.Object(
  {
    name: Type.Optional(
      Type.String({ description: "Root package name for parent-specific Bun rules." })
    ),
    private: Type.Optional(
      Type.Boolean({ description: "Whether the repository root is excluded from publication." })
    ),
    type: Type.Optional(
      Type.String({ description: "Module system selected by the repository root." })
    ),
    packageManager: Type.Optional(
      Type.String({ description: "Package manager and version selected by the repository root." })
    ),
    workspaces: Type.Optional(
      Type.Array(Type.String(), { description: "Bun workspace roots owned by the repository." })
    ),
    scripts: Type.Optional(
      Type.Record(Type.String(), Type.String(), {
        description: "Root command faces delegated to the Nx scheduler.",
      })
    ),
    devDependencies: Type.Optional(
      Type.Record(Type.String(), Type.String(), {
        description: "Development tools installed at the repository root.",
      })
    ),
    dependencies: Type.Optional(
      Type.Record(Type.String(), Type.String(), {
        description: "Runtime dependencies installed at the repository root.",
      })
    ),
    optionalDependencies: Type.Optional(
      Type.Record(Type.String(), Type.String(), {
        description: "Optional dependencies installed at the repository root.",
      })
    ),
    peerDependencies: Type.Optional(
      Type.Record(Type.String(), Type.String(), {
        description: "Peer dependencies declared by the repository root.",
      })
    ),
    overrides: Type.Optional(
      Type.Record(Type.String(), Type.Unknown(), {
        description: "Root dependency versions overridden during Bun resolution.",
      })
    ),
    resolutions: Type.Optional(
      Type.Record(Type.String(), Type.Unknown(), {
        description: "Root dependency versions selected during Bun resolution.",
      })
    ),
    patchedDependencies: Type.Optional(
      Type.Record(Type.String(), Type.String(), {
        description: "Dependency patches applied by Bun during installation.",
      })
    ),
    nx: Type.Optional(
      Type.Object(
        {
          includedScripts: Type.Optional(
            Type.Array(Type.String(), {
              description: "Root scripts intentionally projected into the Nx project graph.",
            })
          ),
        },
        { additionalProperties: true, description: "Nx root package projection controls." }
      )
    ),
  },
  { additionalProperties: true, description: "Bun Nx repository package metadata." }
);

type RootPackage = Static<typeof RootPackageSchema>;

const TypeScriptConfigSchema = Type.Object(
  {
    compilerOptions: Type.Optional(
      Type.Object(
        {
          plugins: Type.Optional(
            Type.Array(Type.Object({ name: Type.String() }, { additionalProperties: true }))
          ),
          types: Type.Optional(
            Type.Array(Type.String(), {
              description: "Ambient type packages loaded by the repository compiler.",
            })
          ),
        },
        {
          additionalProperties: true,
          description: "Compiler foundation and consumer-specific TypeScript options.",
        }
      )
    ),
  },
  { additionalProperties: true }
);

type TypeScriptConfig = Static<typeof TypeScriptConfigSchema>;
type TypeScriptCompilerOptions = Readonly<Record<string, unknown> & { types?: readonly string[] }>;

const HabitatProjectSchema = Type.Object(
  {
    name: Type.Literal("habitat", {
      description: "Canonical Nx identity for repository-wide Habitat policy tasks.",
    }),
    root: Type.Literal("scripts/habitat", {
      description: "Canonical owner root for repository-wide Habitat policy tasks.",
    }),
    tags: Type.Tuple([Type.Literal("type:tool"), Type.Literal("role:architecture-policy")], {
      description: "Canonical Nx classification for the Habitat policy owner.",
    }),
    targets: Type.Record(Type.String(), Type.Unknown(), {
      description: "Nx tasks owned by the repository-wide Habitat policy project.",
    }),
  },
  { additionalProperties: true }
);

/** Nx options consumed by the portable Habitat repository preset. */
export type HabitatRepositoryPresetOptions = Readonly<{
  packageManager: string;
}>;

/** Reports whether dependency installation must follow repository generation. */
export type HabitatRepositoryPresetResult = Readonly<{
  packageChanged: boolean;
}>;

const packageValidator = new Validator({}, RootPackageSchema);
const habitatProjectValidator = new Validator({}, HabitatProjectSchema);
const typescriptConfigValidator = new Validator({}, TypeScriptConfigSchema);

const standardWorkspaces = [
  "apps/*",
  "services/*",
  "packages/*",
  "resources/*",
  "plugins/cli/topics/*",
  "plugins/web/app/*",
  "plugins/server/api/*",
  "plugins/server/internal/*",
  "plugins/server/mcp/*",
  "plugins/server/local/*",
  "plugins/async/workflows/*",
  "plugins/async/schedules/*",
  "plugins/async/consumers/*",
  "plugins/agent/tools/*",
  "plugins/desktop/background/*",
] as const;

const standardScripts = {
  build: "nx run-many -t build",
  check: "bun scripts/habitat/check.mjs",
  ci: "bun scripts/habitat/check.mjs --ci",
  "ci:affected": "nx affected -t build,check,test",
  format: "nx run habitat:format",
  lint: "nx run habitat:lint",
  test: "nx run-many -t test",
  typecheck: "nx run-many -t typecheck",
} as const;

function standardDevDependencies(
  packageJson: RootPackage,
  bunVersion: string,
  nxVersion: string
): Readonly<Record<string, string>> {
  // Existing projects keep their exact pin. assertBunPackage rejects unsupported
  // or conflicting declarations before the preset writes any files.
  function pin(name: string, current: string, previous: string): string {
    const selected = selectedToolVersion(packageJson, name);
    if (selected === previous || selected === current) return selected;
    return nxVersion === LEGACY_NX_VERSION ? previous : current;
  }
  return {
    "@biomejs/biome": pin("@biomejs/biome", BIOME_VERSION, PREVIOUS_BIOME_VERSION),
    "@nx/eslint": nxVersion,
    "@nx/eslint-plugin": nxVersion,
    "@typescript-eslint/parser": pin(
      "@typescript-eslint/parser",
      TYPESCRIPT_ESLINT_PARSER_VERSION,
      PREVIOUS_TYPESCRIPT_ESLINT_PARSER_VERSION
    ),
    "@types/node": pin("@types/node", NODE_TYPES_VERSION, PREVIOUS_NODE_TYPES_VERSION),
    "bun-types": bunVersion,
    eslint: pin("eslint", ESLINT_VERSION, PREVIOUS_ESLINT_VERSION),
    nx: nxVersion,
    typescript: "5.9.3",
  };
}

function selectedToolVersion(packageJson: RootPackage, name: string): unknown {
  const override = packageJson.overrides?.[name];
  return (
    packageJson.devDependencies?.[name] ??
    (bunRuleObject(override) ? override["."] : override) ??
    packageJson.resolutions?.[name]
  );
}

export const standardNamedInputs: NonNullable<NxJsonConfiguration["namedInputs"]> = {
  default: ["{projectRoot}/**/*", "!{projectRoot}/dist/**", "!{projectRoot}/coverage/**"],
  production: [
    "default",
    "!{projectRoot}/test/**",
    "!{projectRoot}/**/*.test.*",
    "!{projectRoot}/**/*.spec.*",
  ],
  bunToolchain: [
    "{workspaceRoot}/package.json",
    "{workspaceRoot}/bun.lock",
    "{workspaceRoot}/bunfig.toml",
  ],
  typescriptRuntime: ["bunToolchain", "{workspaceRoot}/tsconfig.base.json"],
};

type NamedInputs = NonNullable<NxJsonConfiguration["namedInputs"]>;
type CheckInput = NamedInputs[string][number];

/** An added input can narrow the hash through a fileset or another named input. */
export function preservesCheckInputs(
  required: readonly CheckInput[],
  actual: readonly CheckInput[],
  named: NamedInputs = {}
): boolean {
  const seen = new Set<string>();
  function additive(input: CheckInput): boolean {
    if (typeof input !== "string") {
      if ("fileset" in input) return !input.fileset.startsWith("!");
      if (!("input" in input)) return true;
      return additive(input.input);
    }
    const name = input.replace(/^\^/, "");
    if (name.startsWith("!")) return false;
    if (!Object.hasOwn(named, name) || seen.has(name)) return true;
    seen.add(name);
    return named[name].every(additive);
  }
  function present(item: CheckInput): boolean {
    if (actual.some((entry) => isDeepStrictEqual(entry, item))) return true;
    // Nx 24.2 keeps the ESLint config in the hash even under file tracing.
    // Extra selectors such as dependencies: true would change its scope.
    return (
      typeof item === "string" &&
      (item.startsWith("{workspaceRoot}/") || item.startsWith("{projectRoot}/")) &&
      actual.some((entry) => isDeepStrictEqual(entry, { fileset: item, always: true }))
    );
  }
  return (
    required.every(present) &&
    actual.every(
      (item) => required.some((entry) => isDeepStrictEqual(entry, item)) || additive(item)
    )
  );
}

export function coversCheckInput(
  key: "default" | "bunToolchain" | "typescriptRuntime",
  named: NamedInputs
): boolean {
  // Preset exclusions are optional. Leaving them out only widens the hash.
  const required = standardNamedInputs[key].filter(
    (item) => typeof item !== "string" || !item.startsWith("!") || named[key]?.includes(item)
  );
  return preservesCheckInputs(required, named[key] ?? [], named);
}

const nativeNxPresetNamedInputs: Readonly<Record<string, unknown>> = {
  default: ["{projectRoot}/**/*", "sharedGlobals"],
  production: ["default"],
};

const nxEslintPlugin = {
  plugin: "@nx/eslint/plugin",
  options: { targetName: "check:boundaries" },
} as const satisfies PluginConfiguration;

const boundaryInputs = [
  "{workspaceRoot}/bun.lock",
  { env: "NX_CACHE_PROJECT_GRAPH" },
  { env: "NX_WORKSPACE_DATA_DIRECTORY" },
];
/** Minimum inputs expected after Nx merges the native ESLint target and these defaults. */
export const presetBoundaryInputs = [
  "default",
  "^default",
  "{workspaceRoot}/eslint.config.mjs",
  "{workspaceRoot}/tools/eslint-rules/**/*",
  { externalDependencies: ["eslint"] },
  ...boundaryInputs,
];

const standardTargetDefaults = {
  build: {
    cache: true,
    dependsOn: ["^build"],
    inputs: ["production", "^production", "typescriptRuntime"],
    outputs: ["{projectRoot}/dist"],
  },
  check: {
    cache: false,
    dependsOn: [
      { projects: ["habitat"], target: "lint" },
      "check:boundaries",
      "typecheck",
      "verify",
      "check:policy",
      "^check",
    ],
    outputs: [],
  },
  test: {
    cache: true,
    dependsOn: ["^build"],
    inputs: ["default", "^default", "typescriptRuntime"],
    outputs: [],
  },
  typecheck: {
    cache: true,
    dependsOn: ["^build"],
    inputs: ["default", "^default", "typescriptRuntime"],
    outputs: [],
  },
  verify: {
    cache: false,
    dependsOn: ["build", "^build"],
    outputs: [],
  },
} satisfies NonNullable<NxJsonConfiguration["targetDefaults"]>;

// A project opts in with a target of its own. Each editor and check then see
// the same TypeScript project, including its own JSX, ambient types and tests.
export const effectTarget = {
  executor: "nx:run-commands",
  cache: true,
  dependsOn: ["^build"],
  inputs: [
    "default",
    "^default",
    "typescriptRuntime",
    { runtime: "bun --version" },
    { dependentTasksOutputFiles: "**/*.d.{ts,mts,cts}", transitive: true },
  ],
  outputs: [],
  options: {
    cwd: "{projectRoot}",
    command: "effect-tsgo tsc@7.1.2 --checkers 1 --noEmit --pretty false -p tsconfig.json",
  },
} satisfies NonNullable<NxJsonConfiguration["targetDefaults"]>[string];

const effectTargetDefaults = {
  ...standardTargetDefaults,
  [EFFECT_TARGET]: effectTarget,
};

/** Only emit project opt-ins where the preset supplies their executor. */
export function effectDiagnosticsEnabled(tree: Tree): boolean {
  const defaults = readNxJson(tree)?.targetDefaults;
  return isDeepStrictEqual(defaults?.[EFFECT_TARGET], effectTarget);
}

function existingEffectOwner(
  tree: Tree,
  manifest: RootPackage,
  projects: ReturnType<typeof getProjects>
): string | undefined {
  if (effectDiagnosticsEnabled(tree)) return;
  const dependencies = [
    manifest.devDependencies,
    manifest.dependencies,
    manifest.optionalDependencies,
    manifest.peerDependencies,
  ];
  if (dependencies.some((deps) => deps?.[EFFECT_PLUGIN] || deps?.["@effect/tsgo"])) {
    return "package.json";
  }
  const defaults = readNxJson(tree)?.targetDefaults;
  const targets = [EFFECT_TARGET, "check:effect"];
  for (const target of targets) {
    if (defaults?.[target] || manifest.scripts?.[target]) return target;
  }
  // The generator's getProjects omits targets inferred from package scripts.
  for (const [name, project] of projects) {
    const path = joinPathFragments(project.root, "package.json");
    const scripts = tree.isFile(path) ? readJson<RootPackage>(tree, path).scripts : undefined;
    for (const target of targets) {
      if (project.targets?.[target] || scripts?.[target] !== undefined) return `${name}:${target}`;
    }
  }
}

const bunfig = `env = false

[install]
linker = "isolated"
# Registry versions remain registry consumers; source relationships opt in with workspace:*.
linkWorkspacePackages = false
`;

const previousEslintConfig = `import nxPlugin from "@nx/eslint-plugin";
import tsParser from "@typescript-eslint/parser";

export default [
  { ignores: ["**/dist/**"] },
  ...nxPlugin.configs["flat/base"],
  {
    files: ["**/*.{js,jsx,cjs,mjs,ts,tsx,cts,mts}"],
    ignores: [
      "**/node_modules/**",
      "**/coverage/**",
      "**/.nx/**",
      "**/.habitat/cache/**",
      "**/.tmp/**",
    ],
    rules: {
      "@nx/enforce-module-boundaries": [
        "error",
        {
          allow: [],
          depConstraints: [],
          enforceBuildableLibDependency: false,
        },
      ],
    },
  },
  {
    files: ["**/*.{ts,tsx,cts,mts}"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
  },
];
`;

const eslintConfig = `import { requireBoundaryGraph } from "@habitat-ai/cli/nx-check";
${previousEslintConfig.replace("export default [", "export default [\n  requireBoundaryGraph(),")}`;

const standardTypeScriptCompilerOptions = {
  target: "ES2022",
  module: "ESNext",
  moduleResolution: "Bundler",
  lib: ["ES2022"],
  strict: true,
  skipLibCheck: true,
  types: ["bun-types", "node"],
} as const;

/**
 * Admits package-owned initialization only for the canonical Bun consumer shape.
 * The check runs before the generator plans package, Nx, hook, or policy changes.
 */
export function assertHabitatBunConsumer(tree: Tree): string {
  assertBunRepositoryArtifacts(tree);
  const packageJson = readRootPackage(tree);
  const packageManager = requireBunPackageManager(
    packageJson.packageManager,
    "Habitat initialization"
  );
  const nxPackageManager = requireNxJson(tree).cli?.packageManager;
  if (nxPackageManager !== undefined && nxPackageManager !== "bun") {
    throw new Error(
      `Habitat initialization requires Nx package manager 'bun'; received '${nxPackageManager}'.`
    );
  }
  return packageManager;
}

/** Check the initialized foundation and any existing selections before staging an example. */
export function assertExampleFoundation(
  tree: Tree,
  binding: HabitatConsumerBinding,
  packageNames: ReadonlySet<string>,
  versions: Readonly<Record<string, string>>
): void {
  assertHabitatBunConsumer(tree);
  const root = readRootPackage(tree);
  if (
    !(root.dependencies?.["@habitat-ai/cli"] ?? root.devDependencies?.["@habitat-ai/cli"]) ||
    !readTypeScriptConfig(tree) ||
    getProjects(tree).get("habitat")?.root !== "scripts/habitat" ||
    planHabitatNxRegistration(requireNxJson(tree), binding).changed
  ) {
    throw new Error(
      "Run bunx nx generate @habitat-ai/cli:init --no-interactive at the workspace root before generating the greeting example."
    );
  }
  const parents = new Set([...packageNames, ...Object.keys(versions)]);
  for (const [name, version] of Object.entries(versions)) {
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ] as const) {
      const selector = root[field]?.[name];
      if (selector !== undefined && !semver.satisfies(version, selector)) {
        throw new Error(
          `The greeting example requires ${name}@${version}. Align package.json ${field} entry '${name}@${selector}' and run bun install first.`
        );
      }
    }
    for (const control of ["overrides", "resolutions"] as const) {
      if (replacesDependency(root, control, name, version, parents, versions)) {
        throw new Error(
          `The greeting example requires ${name}@${version}. Align the conflicting package.json ${control} entry and run bun install first.`
        );
      }
    }
  }
}

const biomeSettings = {
  vcs: {
    enabled: true,
    clientKind: "git",
    useIgnoreFile: true,
  },
  files: {
    ignoreUnknown: true,
    includes: [
      "**",
      "!**/node_modules/**",
      "!**/dist/**",
      "!**/coverage/**",
      "!**/.venv/**",
      "!.nx/**",
      "!.habitat/cache/**",
      "!**/.tmp/**",
    ],
  },
  formatter: {
    enabled: true,
    useEditorconfig: true,
    formatWithErrors: false,
    indentStyle: "space",
    indentWidth: 2,
    lineWidth: 100,
    lineEnding: "lf",
  },
  linter: {
    enabled: true,
    rules: {
      preset: "none",
      correctness: {
        noConstAssign: "error",
        noSelfAssign: "error",
        noUnreachable: "error",
        noUnreachableSuper: "error",
        noUnsafeFinally: "error",
        noUnsafeOptionalChaining: "error",
        useIsNan: "error",
        useValidTypeof: "error",
      },
      suspicious: {
        noDebugger: "error",
        noDuplicateCase: "error",
        noDuplicateClassMembers: "error",
        noDuplicateJsxProps: "error",
        noDuplicateObjectKeys: "error",
        noDuplicateParameters: "error",
        noFallthroughSwitchClause: "error",
        noGlobalIsFinite: "error",
        noGlobalIsNan: "error",
        noSparseArray: "error",
        noWith: "error",
        useGetterReturn: "error",
      },
    },
  },
  javascript: {
    formatter: {
      quoteStyle: "double",
      semicolons: "always",
      trailingCommas: "es5",
    },
  },
  assist: {
    enabled: true,
    actions: {
      source: {
        organizeImports: "on",
      },
    },
  },
} as const;

// Biome normalizes ASCII extensions. Nx hashes and selects matching paths case-sensitively.
const biomeExtensions =
  "js,mjs,jsx,cjs,ts,mts,cts,tsx,json,jsonld,webapp,webmanifest,jsonc,code-snippets,code-workspace,sublime-build,sublime-commands,sublime-completions,sublime-keymap,sublime-macro,sublime-menu,sublime-mousemap,sublime-project,sublime-settings,sublime-theme,sublime-workspace,sublime_metrics,sublime_session,css,graphqls,graphql,gql,html,svg,astro,vue,svelte,grit";
const lintExtensions = biomeExtensions.replace(
  /[a-z]/g,
  (letter) => `[${letter}${letter.toUpperCase()}]`
);

const habitatProjectDocument = {
  $schema: "../../node_modules/nx/schemas/project-schema.json",
  name: "habitat",
  root: "scripts/habitat",
  tags: ["type:tool", "role:architecture-policy"],
  targets: {
    lint: {
      executor: "nx:run-commands",
      cache: true,
      inputs: [
        `{workspaceRoot}/**/*.{${lintExtensions}}`,
        "{workspaceRoot}/**/mcmod.info",
        "{workspaceRoot}/.editorconfig",
        "{workspaceRoot}/.gitignore",
        "{workspaceRoot}/biome.json",
        "bunToolchain",
      ],
      outputs: [],
      options: {
        command: "biome lint --diagnostic-level=error .",
      },
    },
    format: {
      executor: "nx:run-commands",
      cache: false,
      options: {
        command: "biome format --write .",
      },
    },
    check: {
      executor: "@habitat-ai/cli:verify-checks",
      cache: false,
      outputs: [],
    },
  },
} as const;

/** Canonical workspace lint configuration checked against the resolved Nx target. */
export const presetLintTarget = habitatProjectDocument.targets.lint;
const previousTarget = { executor: "nx:noop", cache: false, outputs: [] };

// A previously generated 2.5.3 workspace may still have the original exact lint target.
// Accept it on re-entry without changing consumer files. New targets always cover mixed case.
const originalLintTarget = {
  ...habitatProjectDocument.targets.lint,
  inputs: [
    `{workspaceRoot}/**/*.{${biomeExtensions}}`,
    "{workspaceRoot}/**/{.all-contributorsrc,.arcconfig,.auto-changelog,.bowerrc,.c8rc,.htmlhintrc,.imgbotconfig,.jslintrc,.nycrc,.tern-config,.tern-project,.vuerc,.watchmanconfig,.ember-cli,.jscsrc,.jshintrc,.babelrc,.hintrc,.swcrc,mcmod.info}",
    ...habitatProjectDocument.targets.lint.inputs.slice(2),
  ],
};

type TextFilePlan = Readonly<{
  contents: string;
  path: string;
}>;

/**
 * Converges one repository on Habitat's portable Bun/Nx configuration.
 *
 * Product inventory, policy selections, documentation routers, aliases, release
 * policy, and hosted CI remain consumer-owned and are never generated here.
 */
export function initializeHabitatBunRepository(
  tree: Tree,
  binding: HabitatConsumerBinding,
  options: HabitatRepositoryPresetOptions
): HabitatRepositoryPresetResult {
  assertBunManager(options.packageManager);
  assertBunRepositoryArtifacts(tree);
  const packageJson = readRootPackage(tree);
  const selectedTypes = selectedToolVersion(packageJson, "bun-types");
  const retainedNx = packageJson.devDependencies?.nx;
  const legacyNx = retainedNx === LEGACY_NX_VERSION;
  const inferredBunVersion =
    ADMITTED_BUN_VERSIONS.find((version) => version === selectedTypes) ??
    (legacyNx ? LEGACY_BUN_VERSION : DEFAULT_BUN_VERSION);
  const packageManager = requireBunPackageManager(
    packageJson.packageManager ?? `bun@${inferredBunVersion}`,
    "Habitat repository preset"
  );
  const nxVersion = legacyNx || retainedNx === PREVIOUS_NX_VERSION ? retainedNx : NX_VERSION;
  const toolDependencies = standardDevDependencies(
    packageJson,
    packageManager.slice("bun@".length),
    nxVersion
  );
  assertBunPackage(packageJson, toolDependencies);
  // Nx 23.1.1 can read a retained v1 lock but cannot read the newer formats.
  if (legacyNx) {
    if (packageManager !== `bun@${LEGACY_BUN_VERSION}` && requiresV3Lock(packageJson)) {
      throw new Error(
        `Scoped Bun rules require a version 3 bun.lock with ${packageManager}. Upgrade Nx ${LEGACY_NX_VERSION} before applying those rules.`
      );
    }
    const compatibleLock = tree.exists("bun.lock")
      ? readJson<{ lockfileVersion?: unknown }>(tree, "bun.lock")?.lockfileVersion === 1
      : packageManager === `bun@${LEGACY_BUN_VERSION}`;
    if (!compatibleLock) {
      throw new Error(
        `Nx ${LEGACY_NX_VERSION} requires a version 1 bun.lock with ${packageManager}. Upgrade Nx before regenerating the lockfile.`
      );
    }
  }
  const biomeVersion = toolDependencies["@biomejs/biome"];
  const biomeConfig = jsonDocument({
    $schema: `https://biomejs.dev/schemas/${biomeVersion}/schema.json`,
    ...biomeSettings,
  });
  assertCanonicalTextFoundation(tree, biomeConfig);
  const workspaces = planWorkspaces(tree, packageJson);
  const projects = assertHabitatProjectAuthority(tree, biomeVersion);
  const owner = existingEffectOwner(tree, packageJson, projects);
  const enableEffect = owner === undefined;
  const tools = enableEffect ? { ...toolDependencies, ...effectTools } : toolDependencies;
  if (enableEffect) assertBunTools(packageJson, effectTools);
  if (owner)
    logger.warn(`Kept existing Effect tooling at ${owner}. Habitat did not add its Effect check.`);
  const nextPackage = planRootPackage(packageJson, packageManager, tools, workspaces);
  const typescriptConfig = readTypeScriptConfig(tree);
  const nxJson = requireNxJson(tree);
  const nxRegistration = planHabitatNxRegistration(nxJson, binding);
  const nextNx = planNxJson(nxRegistration.value, enableEffect);
  const nextTypeScriptConfig = planTypeScriptConfig(typescriptConfig, enableEffect);
  const { files } = plannedTextFiles(tree, biomeConfig);

  if (!isDeepStrictEqual(packageJson, nextPackage)) writeJson(tree, PACKAGE_PATH, nextPackage);
  if (!isDeepStrictEqual(nxJson, nextNx)) updateNxJson(tree, nextNx);
  if (!isDeepStrictEqual(typescriptConfig, nextTypeScriptConfig)) {
    writeJson(tree, TYPESCRIPT_CONFIG_PATH, nextTypeScriptConfig);
  }
  for (const file of files) tree.write(file.path, file.contents);

  return { packageChanged: !isDeepStrictEqual(packageJson, nextPackage) };
}

/** Adopt the preset check after review, without taking over installation or activation. */
export function adoptWorkspaceChecks(tree: Tree, binding: HabitatConsumerBinding): void {
  assertBunRepositoryArtifacts(tree);
  for (const file of [
    PACKAGE_PATH,
    "nx.json",
    policyFile,
    callerPath,
    HABITAT_PROJECT_PATH,
    "eslint.config.mjs",
  ]) {
    assertExistingPaths(tree, file);
  }
  const pkg = readRootPackage(tree);
  const nx = requireNxJson(tree);
  const errors: string[] = [];
  function inspect<T>(plan: () => T) {
    try {
      return plan();
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (
    !pkg.packageManager?.startsWith("bun@") ||
    !semver.valid(pkg.packageManager.slice(4)) ||
    (nx.cli?.packageManager && nx.cli.packageManager !== "bun")
  )
    errors.push(
      "Declare the installed bun@version in package.json and use bun as the Nx package manager."
    );
  const required = ["nx", "@nx/eslint", "eslint", "@biomejs/biome"];
  for (const suffix of ["js", "cjs", "ts", "mts", "cts"]) {
    const path = "eslint.config." + suffix;
    if (tree.exists(path))
      errors.push(
        `Consolidate ${path} into eslint.config.mjs before adoption. Nx must track the active flat config.`
      );
  }
  const eslint = tree.read("eslint.config.mjs", "utf8");
  if (!eslint?.trim() || eslint === previousEslintConfig || eslint === eslintConfig)
    required.push("@nx/eslint-plugin", "@typescript-eslint/parser");
  const missing = required.filter(
    (name) => !pkg.devDependencies?.[name] && !pkg.dependencies?.[name]
  );
  if (missing.length)
    errors.push(
      `Install with Bun before adoption: ${missing.join(", ")}. Match the installed Nx version for @nx packages.`
    );

  const scripts = pkg.scripts ?? {};
  if (
    scripts.check !== undefined &&
    scripts.check !== previousCheck &&
    scripts.check !== standardScripts.check
  )
    errors.push(
      "Move independent work from package.json scripts.check to a nonrecursive Nx verify target, then remove the custom scheduler."
    );
  if (!pkg.nx?.includedScripts || pkg.nx.includedScripts.includes("check"))
    errors.push(
      "Set package.json nx.includedScripts to the root scripts Nx should run, excluding check. Use [] if there are none."
    );
  const projects = inspect(() => assertHabitatProjectAuthority(tree));
  const plan = projects && inspect(() => plannedTextFiles(tree));
  const registered = inspect(() => planHabitatNxRegistration(nx, binding));
  const plugins = inspect(() => planNxEslintRegistration((registered?.value ?? nx).plugins));
  const boundary = inspect(() => planBoundaryDefaults(nx));

  const namedInputs = { ...nx.namedInputs };
  for (const key of ["default", "bunToolchain"] as const) {
    namedInputs[key] ??= standardNamedInputs[key];
    if (!coversCheckInput(key, namedInputs))
      errors.push(
        `Restore coverage in nx.json namedInputs.${key} (${JSON.stringify(standardNamedInputs[key])}). Move extra exclusions to a named input used by your native targets.`
      );
  }
  const owners = plan?.policy.owners ?? [];
  if (!owners.length) inspect(() => assertPolicyRunner(nx));
  for (const { owner } of owners) {
    const data = projects?.get(owner);
    inspect(() =>
      assertPolicyRunner(
        nx,
        data && {
          name: owner,
          type: data.projectType === "application" ? "app" : "lib",
          data,
        }
      )
    );
    if (!data?.namedInputs) continue;
    const effective = { ...namedInputs, ...data.namedInputs };
    if (coversCheckInput("default", namedInputs) && !coversCheckInput("default", effective))
      errors.push(
        `${owner}: restore namedInputs.default coverage in the project configuration, including referenced inputs. Keep exclusions on native targets.`
      );
    if (boundary && !preservesCheckInputs(["..."], boundary.inputs, effective))
      errors.push(`${owner}: remove exclusions from project inputs used by check:boundaries.`);
  }
  const check = nx.targetDefaults?.check ?? standardTargetDefaults.check;
  if (
    Array.isArray(check) ||
    !standardTargetDefaults.check.dependsOn.every((required) =>
      check.dependsOn?.some((entry) => isDeepStrictEqual(entry, required))
    )
  )
    errors.push(
      `Preserve the preset dependencies in nx.json targetDefaults.check.dependsOn: ${JSON.stringify(standardTargetDefaults.check.dependsOn)}.`
    );

  if (errors.length || !plan || !plugins || !boundary)
    throw new Error(
      `Resolve the workspace check conflicts before adoption:\n- ${[...new Set(errors)].join("\n- ")}`
    );

  const nextNx: NxJsonConfiguration = {
    ...nx,
    plugins,
    namedInputs,
    targetDefaults: { ...nx.targetDefaults, check, "check:boundaries": boundary },
  };
  const nextScripts: Record<string, string> = { ...scripts, check: standardScripts.check };
  if (scripts.ci === previousCI) nextScripts.ci = standardScripts.ci;
  if (!isDeepStrictEqual(scripts, nextScripts))
    writeJson(tree, PACKAGE_PATH, { ...pkg, scripts: nextScripts });
  if (!isDeepStrictEqual(nx, nextNx)) updateNxJson(tree, nextNx);
  for (const file of plan.files) tree.write(file.path, file.contents);
  if (eslint?.trim() && eslint !== previousEslintConfig && eslint !== eslintConfig)
    logger.info(
      "Keep @nx/enforce-module-boundaries at error severity and include requireBoundaryGraph() from @habitat-ai/cli/nx-check in eslint.config.mjs. Declare imported config inputs or disable boundary caching."
    );
  logger.info(
    "Run bun run check and confirm the reviewed owner count. Chain it into pre-push and use bun scripts/habitat/check.mjs --ci in custom CI. Hooks and approvals were left unchanged."
  );
}

/** Identify workspaces that adopted the Habitat Bun preset. */
export function readAdoptedPresetPackage(tree: Tree, binding: HabitatConsumerBinding) {
  if (
    !tree.isFile(HABITAT_PROJECT_PATH) ||
    readJson(tree, HABITAT_PROJECT_PATH).name !== "habitat" ||
    !readNxJson(tree)?.plugins?.includes(binding.nxPlugin)
  )
    return;
  const manifest = readRootPackage(tree);
  if (!manifest.packageManager?.startsWith("bun@") || !manifest.workspaces) return;
  return manifest;
}

/** An upgrade only extends the owned workspace list and check defaults.
 * Running the full initializer here would reinstall unrelated foundation files.
 */
export function upgradePresetChecks(tree: Tree, binding: HabitatConsumerBinding) {
  const manifest = readAdoptedPresetPackage(tree, binding);
  if (!manifest) return;
  const workspaces = planWorkspaces(tree, manifest);
  const nx = requireNxJson(tree);
  const current = effectDiagnosticsEnabled(tree);
  const owner = existingEffectOwner(tree, manifest, getProjects(tree));
  const enroll =
    current ||
    (!owner &&
      (manifest.scripts?.check === standardScripts.check ||
        manifest.scripts?.check === previousCheck) &&
      isDeepStrictEqual(nx.targetDefaults?.check, standardTargetDefaults.check) &&
      nx.namedInputs?.typescriptRuntime !== undefined);
  const nextPackage = { ...manifest, workspaces };
  if (!enroll) {
    logger.warn(
      `Kept consumer checks at ${owner ?? "the workspace root"}. Review Effect diagnostics separately.`
    );
  } else if (!current) {
    const config = readTypeScriptConfig(tree);
    if (!config) throw new Error(`Missing preset file '${TYPESCRIPT_CONFIG_PATH}'.`);
    assertBunTools(manifest, effectTools);
    nextPackage.devDependencies = { ...manifest.devDependencies, ...effectTools };
    const compilerOptions = config.compilerOptions ?? {};
    const editor = withEffectPlugin(compilerOptions.plugins);
    if (editor !== compilerOptions.plugins) {
      writeJson(tree, TYPESCRIPT_CONFIG_PATH, {
        ...config,
        compilerOptions: { ...compilerOptions, plugins: editor },
      });
    }
    updateNxJson(tree, {
      ...nx,
      targetDefaults: {
        ...nx.targetDefaults,
        [EFFECT_TARGET]: effectTarget,
      },
    });
  }
  const packageChanged = !isDeepStrictEqual(manifest, nextPackage);
  if (packageChanged) writeJson(tree, PACKAGE_PATH, nextPackage);
  return { packageChanged, enroll, addedCompiler: enroll && !current };
}

function readRootPackage(tree: Tree): RootPackage {
  if (!tree.exists(PACKAGE_PATH)) {
    throw new Error("Habitat repository generation requires package.json.");
  }
  const input: unknown = readJson<Record<string, unknown>>(tree, PACKAGE_PATH);
  if (!packageValidator.Check(input)) {
    throw new Error("package.json is not a supported Bun Nx repository document.");
  }
  return input;
}

function requireNxJson(tree: Tree): NxJsonConfiguration {
  const nxJson = readNxJson(tree);
  if (nxJson === null) {
    throw new Error("Habitat repository generation requires nx.json.");
  }
  return nxJson;
}

function readTypeScriptConfig(tree: Tree): TypeScriptConfig | undefined {
  if (!tree.exists(TYPESCRIPT_CONFIG_PATH) || isEmptyTextFile(tree, TYPESCRIPT_CONFIG_PATH)) {
    return undefined;
  }
  const input: unknown = readJson<Record<string, unknown>>(tree, TYPESCRIPT_CONFIG_PATH);
  if (!typescriptConfigValidator.Check(input)) {
    throw new Error(`${TYPESCRIPT_CONFIG_PATH} is not a supported TypeScript configuration.`);
  }
  return input;
}

function assertBunManager(packageManager: string | undefined): void {
  if (packageManager !== "bun") {
    throw new Error(`Habitat repository preset requires Bun; received '${packageManager}'.`);
  }
}

export function admittedBunVersion(packageManager: unknown): string | undefined {
  return ADMITTED_BUN_VERSIONS.find((version) => packageManager === `bun@${version}`);
}

function requireBunPackageManager(packageManager: string | undefined, owner: string): string {
  if (packageManager === undefined || admittedBunVersion(packageManager) === undefined) {
    const admitted = ADMITTED_BUN_VERSIONS.map((version) => `'bun@${version}'`).join(", ");
    throw new Error(`${owner} requires packageManager ${admitted}; received '${packageManager}'.`);
  }
  return packageManager;
}

function assertBunRepositoryArtifacts(tree: Tree): void {
  const alternate = ALTERNATE_PACKAGE_MANAGER_PATHS.find((path) => tree.exists(path));
  if (alternate !== undefined) {
    throw new Error(
      `Habitat repository preset refuses alternate package-manager artifact '${alternate}'.`
    );
  }
}

function assertCanonicalTextFoundation(tree: Tree, biomeConfig: string): void {
  for (const [path, canonical] of [
    ["biome.json", biomeConfig],
    ["bunfig.toml", bunfig],
  ] as const) {
    if (!tree.exists(path) || isEmptyTextFile(tree, path)) continue;
    if (tree.read(path, "utf8") !== canonical) {
      throw new Error(`Habitat repository preset found incompatible foundation file '${path}'.`);
    }
  }
}

function bunRuleObject(rule: unknown): rule is Readonly<Record<string, unknown>> {
  return typeof rule === "object" && rule !== null && !Array.isArray(rule);
}

function withoutGlobPrefix(key: string): string {
  return key.replace(/^(?:\*\*\/)+/, "");
}

// The preset protects direct root tools. The example also protects its own
// packages and selected runtime dependencies. Rules for unrelated parents stay intact.
function replacesDependency(
  packageJson: RootPackage,
  control: "overrides" | "resolutions",
  name: string,
  version: string,
  parents: ReadonlySet<string> = new Set(),
  versions: Readonly<Record<string, string>> = {}
): boolean {
  const rules = packageJson[control];
  if (!rules) return false;
  const owners = packageJson.name ? [packageJson.name, ...parents] : parents;

  function conflicts(key: string, rule: unknown): boolean {
    if (key !== name) {
      if (!key.startsWith(`${name}@`)) return false;
      const range = key.slice(name.length + 1).trim();
      if (!range || !semver.satisfies(version, range)) return false;
    }
    if (!bunRuleObject(rule)) return rule !== version;
    return Object.hasOwn(rule, ".") && rule["."] !== version;
  }

  return Object.entries(rules).some(([selector, rule]) => {
    const key = withoutGlobPrefix(selector);
    // Bun accepts object rules only in overrides. Keep rejecting malformed
    // bare tool resolutions without interpreting their properties as rules.
    if (control === "resolutions" && bunRuleObject(rule)) return selector === name;
    for (const owner of owners) {
      if (key.startsWith(`${owner}>`) || key.startsWith(`${owner}/`)) {
        return conflicts(withoutGlobPrefix(key.slice(owner.length + 1)), rule);
      }
      if (!bunRuleObject(rule)) continue;
      if (
        key === owner ||
        (key.startsWith(`${owner}@`) &&
          versions[owner] &&
          semver.satisfies(versions[owner], key.slice(owner.length + 1)))
      ) {
        if (Object.entries(rule).some(([child, value]) => conflicts(child, value))) return true;
      }
    }
    return conflicts(key, rule);
  });
}

// Bun 1.4+ rewrites even a retained v1 lock when it serializes scoped rules.
// A bare package (including @scope/name) or a self-only rule still fits v1.
function requiresV3Lock(packageJson: RootPackage): boolean {
  const rules = packageJson.overrides ?? packageJson.resolutions ?? {};
  return Object.entries(rules).some(([selector, rule]) => {
    if (!packageJson.overrides && bunRuleObject(rule)) return false;
    const key = withoutGlobPrefix(selector);
    return (
      !/^(?:@[^/]+\/)?[^/@>]+$/.test(key) ||
      (bunRuleObject(rule) && Object.keys(rule).some((child) => child !== "."))
    );
  });
}

function assertBunPackage(
  packageJson: RootPackage,
  toolDependencies: Readonly<Record<string, string>>
): void {
  if (packageJson.private === false) {
    throw new Error("Habitat repository preset requires a private workspace root.");
  }
  if (packageJson.type !== undefined && packageJson.type !== "module") {
    throw new Error("Habitat repository preset requires an ESM workspace root.");
  }
  const conflictingScript = packageJson.nx?.includedScripts?.find((script) =>
    Object.hasOwn(standardScripts, script)
  );
  if (conflictingScript !== undefined) {
    throw new Error(
      `Habitat repository preset requires nx.includedScripts to exclude scheduler script '${conflictingScript}'.`
    );
  }
  for (const [name, command] of Object.entries(standardScripts)) {
    const existing = packageJson.scripts?.[name];
    if (
      (name === "check" && existing === previousCheck) ||
      (name === "ci" && existing === previousCI)
    )
      continue;
    if (existing !== undefined && existing !== command) {
      throw new Error(
        `Habitat repository preset found incompatible root scheduler script '${name}'.`
      );
    }
  }
  assertBunTools(packageJson, toolDependencies);
}

function assertBunTools(
  packageJson: RootPackage,
  toolDependencies: Readonly<Record<string, string>>
): void {
  for (const [name, version] of Object.entries(toolDependencies)) {
    for (const bucket of ["dependencies", "optionalDependencies", "peerDependencies"] as const) {
      if (packageJson[bucket]?.[name] !== undefined) {
        throw new Error(
          `Habitat repository preset requires tool dependency '${name}' in devDependencies.`
        );
      }
    }
    const existing = packageJson.devDependencies?.[name];
    if (existing !== undefined && existing !== version) {
      throw new Error(
        `Habitat repository preset found incompatible tool dependency '${name}@${existing}'.`
      );
    }
    for (const control of ["overrides", "resolutions"] as const) {
      if (replacesDependency(packageJson, control, name, version)) {
        throw new Error(
          `Habitat repository preset found incompatible ${control} selection for tool '${name}'.`
        );
      }
    }
    const patched = Object.keys(packageJson.patchedDependencies ?? {}).find(
      (specifier) => specifier === name || specifier.startsWith(`${name}@`)
    );
    if (patched !== undefined) {
      throw new Error(`Habitat repository preset refuses patched foundation tool '${patched}'.`);
    }
  }
}

function assertHabitatProjectAuthority(tree: Tree, biomeVersion?: string) {
  const emptyHabitatProject = isEmptyTextFile(tree, HABITAT_PROJECT_PATH);
  const projects = getProjects(emptyHabitatProject ? withoutHabitatProject(tree) : tree);
  const project = projects.get("habitat");
  if (project !== undefined && project.root !== "scripts/habitat") {
    throw new Error(
      `Habitat repository preset found project 'habitat' at incompatible root '${project.root}'.`
    );
  }
  const conflictingRootOwner = [...projects.entries()].find(
    ([name, configuration]) => name !== "habitat" && configuration.root === "scripts/habitat"
  );
  if (conflictingRootOwner !== undefined) {
    throw new Error(
      `Habitat repository preset found root 'scripts/habitat' owned by incompatible project '${conflictingRootOwner[0]}'.`
    );
  }
  if (!tree.exists(HABITAT_PROJECT_PATH) || emptyHabitatProject) return projects;

  const input: unknown = readJson<Record<string, unknown>>(tree, HABITAT_PROJECT_PATH);
  if (!habitatProjectValidator.Check(input)) {
    throw new Error(`${HABITAT_PROJECT_PATH} is not a compatible Habitat policy project.`);
  }
  if (Object.hasOwn(input, "projectType")) {
    throw new Error(`${HABITAT_PROJECT_PATH} must not declare projectType.`);
  }
  for (const target of ["check", "format", "lint"] as const) {
    if (target === "format" && biomeVersion === undefined) continue;
    if (target === "lint" && biomeVersion === undefined) {
      const inputs = project?.targets?.lint?.inputs;
      if (
        inputs &&
        isDeepStrictEqual(input.targets.lint, { ...presetLintTarget, inputs }) &&
        preservesCheckInputs(presetLintTarget.inputs, inputs, {
          ...readNxJson(tree)?.namedInputs,
          ...project.namedInputs,
        })
      )
        continue;
    }
    if (
      target === "lint" &&
      (biomeVersion === undefined || biomeVersion === PREVIOUS_BIOME_VERSION) &&
      isDeepStrictEqual(input.targets.lint, originalLintTarget)
    )
      continue;
    if (target === "check" && isDeepStrictEqual(input.targets.check, previousTarget)) continue;
    if (!isDeepStrictEqual(input.targets[target], habitatProjectDocument.targets[target])) {
      throw new Error(`${HABITAT_PROJECT_PATH} has incompatible Habitat target '${target}'.`);
    }
  }
  return projects;
}

function planWorkspaces(tree: Tree, manifest: RootPackage) {
  const previous = manifest.workspaces ?? [];
  const next = [...new Set([...standardWorkspaces, ...previous])];
  assertAddedWorkspaceNames(tree, previous, next);
  return next;
}

function planRootPackage(
  packageJson: RootPackage,
  packageManager: string,
  toolDependencies: Readonly<Record<string, string>>,
  workspaces: string[]
): RootPackage {
  return {
    ...packageJson,
    private: true,
    type: "module",
    packageManager,
    workspaces,
    scripts: {
      ...standardScripts,
      ...packageJson.scripts,
      check: standardScripts.check,
      ci: standardScripts.ci,
    },
    nx: { ...packageJson.nx, includedScripts: [...(packageJson.nx?.includedScripts ?? [])] },
    devDependencies: { ...packageJson.devDependencies, ...toolDependencies },
  };
}

function assertPolicyRunner(nx: NxJsonConfiguration, project?: ProjectGraphProjectNode) {
  // Use the pinned Nx resolver. Executor, target name and globs can each win
  // depending on which entries match the plugin and the reviewed project.
  const match = resolveApplicableTargetDefaults(
    "check:policy",
    nx.targetDefaults,
    "@habitat-ai/cli:check-policy",
    { sourcePlugin: "@habitat-ai/cli/nx-plugin", projectName: project?.name, projectNode: project }
  );
  if (!match) return;
  const { key, config } = match;
  if (config.options?.command === "bun scripts/required-policy.mjs capture") {
    throw new Error(
      `Remove the old capture entry from targetDefaults['${key}'] in nx.json. Use the current required-policy.mjs CI example with the approved selection.`
    );
  }
  const named = { ...nx.namedInputs, ...project?.data.namedInputs };
  if (config.inputs && !preservesCheckInputs(["..."], config.inputs, named)) {
    throw new Error(
      `Preserve inferred check:policy inputs in nx.json targetDefaults['${key}'] with "..." and no extra exclusions.`
    );
  }
}

function planNxJson(nxJson: NxJsonConfiguration, enableEffect: boolean): NxJsonConfiguration {
  assertReservedNxValues(
    "named input",
    nxJson.namedInputs,
    standardNamedInputs,
    nativeNxPresetNamedInputs
  );
  assertPolicyRunner(nxJson);
  const targets = enableEffect ? effectTargetDefaults : standardTargetDefaults;
  assertReservedNxValues("target default", nxJson.targetDefaults, targets, standardTargetDefaults);
  const plugins = planNxEslintRegistration(nxJson.plugins);
  return {
    ...nxJson,
    plugins,
    namedInputs: { ...nxJson.namedInputs, ...standardNamedInputs },
    targetDefaults: {
      ...nxJson.targetDefaults,
      ...targets,
      "check:boundaries": planBoundaryDefaults(nxJson),
    },
  };
}

/** Preserve extra inputs for local ESLint configuration without replacing Nx inference. */
function planBoundaryDefaults(nx: NxJsonConfiguration) {
  const existing = nx.targetDefaults?.["check:boundaries"] ?? {};
  if (
    Array.isArray(existing) ||
    Object.keys(existing).some((name) => name !== "inputs" && name !== "cache")
  ) {
    throw new Error(
      "Keep only inputs and cache in the check:boundaries target default in nx.json."
    );
  }
  const inputs = [...(existing.inputs ?? ["..."])];
  if (!preservesCheckInputs(["..."], inputs, nx.namedInputs)) {
    throw new Error(
      'Preserve inferred check:boundaries inputs with "..." and no extra exclusions in nx.json.'
    );
  }
  for (const required of boundaryInputs) {
    if (!inputs.some((input) => isDeepStrictEqual(input, required))) inputs.push(required);
  }
  return { ...existing, inputs };
}

function planNxEslintRegistration(
  plugins: PluginConfiguration[] | undefined
): PluginConfiguration[] {
  const existing = plugins ?? [];
  const matches = existing.filter(
    (plugin) => (typeof plugin === "string" ? plugin : plugin.plugin) === nxEslintPlugin.plugin
  );
  if (matches.length > 1) {
    throw new Error("nx.json contains multiple Nx ESLint plugin registrations.");
  }
  const match = matches[0];
  if (match !== undefined && !isDeepStrictEqual(match, nxEslintPlugin)) {
    throw new Error("nx.json contains an incompatible Nx ESLint plugin registration.");
  }
  return match === undefined ? [...existing, nxEslintPlugin] : [...existing];
}

function assertReservedNxValues(
  kind: string,
  existing: Readonly<Record<string, unknown>> | undefined,
  canonical: Readonly<Record<string, unknown>>,
  admittedPredecessors: Readonly<Record<string, unknown>> = {}
): void {
  for (const [name, value] of Object.entries(canonical)) {
    const current = existing?.[name];
    const predecessor = admittedPredecessors[name];
    if (
      current !== undefined &&
      !isDeepStrictEqual(current, value) &&
      !isDeepStrictEqual(current, predecessor)
    ) {
      throw new Error(`Habitat repository preset found incompatible Nx ${kind} '${name}'.`);
    }
  }
}

function withEffectPlugin(plugins: { name: string }[] = []) {
  return plugins.some((plugin) => plugin.name === EFFECT_PLUGIN)
    ? plugins
    : [...plugins, { name: EFFECT_PLUGIN }];
}

function planTypeScriptConfig(
  config: TypeScriptConfig | undefined,
  enableEffect: boolean
): TypeScriptConfig {
  const existing = (config?.compilerOptions ?? {}) as TypeScriptCompilerOptions;
  for (const [name, value] of Object.entries(standardTypeScriptCompilerOptions)) {
    if (name === "types") continue;
    const current = existing[name];
    if (current !== undefined && !isDeepStrictEqual(current, value)) {
      throw new Error(
        `Habitat repository preset found incompatible TypeScript compiler option '${name}'.`
      );
    }
  }
  return {
    ...config,
    compilerOptions: {
      ...standardTypeScriptCompilerOptions,
      ...existing,
      ...(enableEffect && { plugins: withEffectPlugin(config?.compilerOptions?.plugins) }),
      types: [...new Set([...standardTypeScriptCompilerOptions.types, ...(existing.types ?? [])])],
    },
  };
}

function plannedTextFiles(tree: Tree, biomeConfig?: string) {
  let policy = emptyPolicy;
  const files: TextFilePlan[] = [];
  const fresh = !tree.exists(HABITAT_PROJECT_PATH) || isEmptyTextFile(tree, HABITAT_PROJECT_PATH);
  if (biomeConfig === undefined || tree.exists(policyFile))
    policy = readPolicy(tree.read(policyFile, "utf8"));
  else if (
    fresh &&
    !tree.exists(callerPath) &&
    readRootPackage(tree).scripts?.check !== standardScripts.check
  ) {
    files.push({ path: policyFile, contents: jsonDocument(emptyPolicy) });
  } else {
    throw new Error(
      `Restore ${policyFile} from version control. For initial adoption, install the new Habitat pair, run ${reviewCommand}, review the owners, rerun without --dry-run and repeat initialization.`
    );
  }
  if (!fresh) {
    const project = readJson<Static<typeof HabitatProjectSchema>>(tree, HABITAT_PROJECT_PATH);
    const upgradeCheck = isDeepStrictEqual(project.targets.check, previousTarget);
    const upgradeLint =
      (upgradeCheck || biomeConfig === undefined) &&
      isDeepStrictEqual(project.targets.lint, originalLintTarget);
    if (upgradeCheck || upgradeLint) {
      if (upgradeCheck) project.targets.check = habitatProjectDocument.targets.check;
      if (upgradeLint) project.targets.lint = presetLintTarget;
      files.push({ path: HABITAT_PROJECT_PATH, contents: jsonDocument(project) });
    }
  }
  if (tree.exists(callerPath) && tree.read(callerPath, "utf8") !== caller)
    throw new Error(`Resolve the incompatible check caller at ${callerPath}.`);
  if (tree.read("eslint.config.mjs", "utf8") === previousEslintConfig)
    files.push({ path: "eslint.config.mjs", contents: eslintConfig });
  const missing = [
    { path: callerPath, contents: caller },
    ...(biomeConfig === undefined
      ? []
      : [
          { path: "biome.json", contents: biomeConfig },
          { path: "bunfig.toml", contents: bunfig },
        ]),
    { path: "eslint.config.mjs", contents: eslintConfig },
    { path: HABITAT_PROJECT_PATH, contents: jsonDocument(habitatProjectDocument) },
  ].filter((file) => !tree.exists(file.path) || isEmptyTextFile(tree, file.path));
  return { files: [...files, ...missing], policy };
}

function isEmptyTextFile(tree: Tree, path: string): boolean {
  return tree.exists(path) && tree.read(path, "utf8")?.trim().length === 0;
}

function withoutHabitatProject(tree: Tree): Tree {
  return new Proxy(tree, {
    get(target, property, receiver) {
      if (property === "listChanges") {
        return () => [
          ...target.listChanges().filter((change) => change.path !== HABITAT_PROJECT_PATH),
          { path: HABITAT_PROJECT_PATH, type: "DELETE" as const, content: null },
        ];
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function jsonDocument(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
