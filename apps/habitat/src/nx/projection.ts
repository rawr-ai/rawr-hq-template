import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { Client } from "@habitat-ai/catalog-service/client";
import {
  type CreateNodes,
  type CreateNodesResultArray,
  escapeGlob,
  type TargetConfiguration,
} from "@nx/devkit";
import { ownerOptions } from "./owner-check.js";
import { policyFile, type RequiredPolicy, readPolicy } from "./required-policy.js";

const HABITAT_CATALOG_PATHS = [
  ".habitat/blueprints/*/blueprint.toml",
  ".habitat/blueprints/*/versions/*/blueprint.toml",
  ".habitat/index.json",
  ".habitat/**/rule.json",
  "**/habitat.toml",
] as const;

const HABITAT_AUTHORITY_GLOB = `{${[...HABITAT_CATALOG_PATHS, policyFile].join(",")}}`;
const DEFAULT_CHECK_TARGET = "check:policy";
const HABITAT_EXECUTABLE = "habitat";
const PORTABLE_OWNER_PROJECT = /^[A-Za-z0-9@][A-Za-z0-9@._/+:-]*$/u;
// Nx hashes output even on failure. Return a fresh key for either an inconclusive
// observation or a failed launch, including a missing or truncated probe.
const GRIT_INPUT = {
  runtime: `bun --no-install --no-env-file -p "await require('./node_modules/@habitat-ai/cli/dist/grit-input.js').gritInput() || crypto.randomUUID()" || node -p "crypto.randomUUID()"`,
} as const;

type Selection = Parameters<Client["catalog"]["observe"]>[0];

function subjectInput(selection: Selection) {
  // Keep all repository-provided identities out of the shell syntax.
  const token = Buffer.from(JSON.stringify(selection)).toString("base64url");
  return {
    runtime: `bun --no-install --no-env-file -p "const d=await require('./node_modules/@habitat-ai/cli/dist/subject-input.js').subjectInput('${token}'); typeof d==='string' && /^[a-f0-9]{64}$/.test(d) ? d : crypto.randomUUID()" || node -p "crypto.randomUUID()"`,
  };
}

type ResolveCatalogResult = Awaited<ReturnType<Client["catalog"]["resolve"]>>;
export type ResolvedCatalog = Extract<ResolveCatalogResult, { _tag: "Resolved" }>["catalog"];
type ResolvedApplication = ResolvedCatalog["applications"][number];
type ResolvedInstance = ResolvedCatalog["instances"][number];
type CompatibilityRule = ResolvedCatalog["compatibility"]["rules"][number];
type TargetInput = NonNullable<TargetConfiguration["inputs"]>[number];

type ProjectProjection = {
  readonly ownerProject: string;
  readonly applicationManifests: Set<string>;
  readonly compatibilityManifests: Set<string>;
  readonly targets: Record<string, TargetConfiguration>;
};

/**
 * Resolves data within the app-owned lifecycle for the workspace being projected by Nx.
 *
 * The Habitat app owns this capability because Nx plugin options are serialized
 * configuration and cannot carry a client, provider, or runtime handle.
 */
export type HabitatCatalogReader = (
  workspaceRoot: string
) => ResolveCatalogResult | Promise<ResolveCatalogResult>;

/** App-owned runtime and provider facts required for sound target caching. */
export type HabitatNxBinding = {
  readonly resolveForWorkspace: HabitatCatalogReader;
  readonly runtimeInputs: readonly [TargetInput, ...TargetInput[]];
};

/**
 * Projects resolved Habitat applications and compatibility rules into native Nx targets.
 *
 * The factory receives the app-owned data reader and runtime cache facts.
 * It does not select providers, discover authority, execute checks, or name
 * projects.
 */
export function createHabitatNxPlugin(
  binding: HabitatNxBinding
): Readonly<{ createNodes: CreateNodes<undefined> }> {
  const createNodes: CreateNodes<undefined> = [
    HABITAT_AUTHORITY_GLOB,
    async (configFiles, _options, context) => {
      const matchedFiles = [...new Set(configFiles.map(normalizeWorkspacePath))].sort();
      const catalog = requireCatalog(await binding.resolveForWorkspace(context.workspaceRoot));
      const required = matchedFiles.includes(policyFile)
        ? readPolicy(readFileSync(join(context.workspaceRoot, policyFile), "utf8"))
        : undefined;
      const projects = projectCatalogOwners(
        catalog,
        binding.runtimeInputs,
        required,
        new Set(matchedFiles)
      );
      return [...projects.entries()]
        .sort(([left], [right]) => compareText(left, right))
        .map(
          ([root, project]) =>
            [
              projectionSource(project),
              {
                projects: {
                  [root]: {
                    targets: Object.fromEntries(
                      Object.entries(project.targets).sort(([left], [right]) =>
                        compareText(left, right)
                      )
                    ),
                  },
                },
              },
            ] as const
        ) satisfies CreateNodesResultArray;
    },
  ];
  return Object.freeze({ createNodes });
}

export function requireCatalog(result: ResolveCatalogResult): ResolvedCatalog {
  if (result._tag === "Rejected") throw rejectedCatalogError(result);
  return result.catalog;
}

export function projectCatalogOwners(
  catalog: ResolvedCatalog,
  runtimeInputs: HabitatNxBinding["runtimeInputs"],
  required?: RequiredPolicy,
  authorityFiles?: ReadonlySet<string>
): ReadonlyMap<string, ProjectProjection> {
  const instances = indexInstances(catalog.instances);
  const rootsByOwner = new Map<string, string>();
  const ownersByRoot = new Map<string, string>();
  const projects = new Map<string, ProjectProjection>();
  const selections = new Map<TargetConfiguration, Selection>();

  for (const [ownerProject, ownerRoot] of Object.entries(catalog.compatibility.ownerRoots).sort(
    ([left], [right]) => compareText(left, right)
  )) {
    recordOwnerRoot(ownerProject, ownerRoot, rootsByOwner, ownersByRoot);
  }

  for (const application of catalog.applications) {
    const instance = requireApplicationInstance(application, instances);
    const manifestPath = requireMatchedManifest(
      application.manifestPath,
      authorityFiles,
      `instance '${instance.id}'`
    );
    const root = recordOwnerRoot(
      application.ownerProject,
      projectRootFor(manifestPath),
      rootsByOwner,
      ownersByRoot
    );
    const project = projectFor(projects, root, application.ownerProject);
    project.applicationManifests.add(manifestPath);

    const targetName = applicationTargetName(application);
    const target = applicationTarget(application, runtimeInputs);
    addLeafTarget(project, targetName, target);
    const entries =
      application.runner.name === "grit" ? application.runner.acquisition.entries : [];
    if (entries.some((entry) => entry.kind === "directory")) {
      // Native Grit can descend into nested projects that ignored-inclusive Nx globs omit.
      target.cache = false;
    } else if (
      application.runner.name === "habitat" ||
      entries.some((entry) => entry.source.kind === "root-pattern")
    ) {
      selections.set(target, { instance: application.instanceId, rule: application.ruleId });
    }
  }

  for (const rule of catalog.compatibility.rules) {
    const root = rootsByOwner.get(rule.ownerProject);
    if (root === undefined) {
      throw new Error(
        `Habitat Nx projection rejected compatibility rule '${rule.ruleId}': owner '${rule.ownerProject}' has no root.`
      );
    }
    const manifestPath = requireMatchedManifest(
      rule.manifestPath,
      authorityFiles,
      `compatibility rule '${rule.ruleId}'`
    );
    const project = projectFor(projects, root, rule.ownerProject);
    project.compatibilityManifests.add(manifestPath);
    const target = compatibilityTarget(rule, runtimeInputs);
    addLeafTarget(project, compatibilityTargetName(rule), target);
    selections.set(target, { rule: rule.ruleId });
  }

  for (const project of projects.values()) {
    const owner = project.ownerProject;
    const options = required
      ? ownerOptions(
          catalog,
          owner,
          required.owners.find((row) => row.owner === owner)?.allowNoMatch ?? []
        )
      : undefined;
    // Collect ordinary filesets before adding selection-specific runtime commands.
    const inputs = ownerInputs(project.targets, runtimeInputs) ?? [];
    const leaves = Object.values(project.targets);
    const cache = leaves.every((target) => target.cache);
    for (const target of leaves) {
      const selection = selections.get(target);
      if (!selection) continue;
      target.inputs?.push(subjectInput(selection));
    }
    if (cache && leaves.some((target) => selections.has(target)))
      inputs.push(subjectInput({ owner }));
    project.targets[DEFAULT_CHECK_TARGET] = ownerTarget(
      owner,
      inputs,
      cache,
      project.compatibilityManifests.size > 0,
      options
    );
  }
  return projects;
}

function recordOwnerRoot(
  ownerProject: string,
  ownerRoot: string,
  rootsByOwner: Map<string, string>,
  ownersByRoot: Map<string, string>
): string {
  const root = normalizeWorkspacePath(ownerRoot);
  const priorRoot = rootsByOwner.get(ownerProject);
  if (priorRoot !== undefined && priorRoot !== root) {
    throw new Error(
      `Habitat Nx projection rejected owner '${ownerProject}': roots '${priorRoot}' and '${root}' collide.`
    );
  }
  const priorOwner = ownersByRoot.get(root);
  if (priorOwner !== undefined && priorOwner !== ownerProject) {
    throw new Error(
      `Habitat Nx projection rejected root '${root}': owners '${priorOwner}' and '${ownerProject}' collide.`
    );
  }
  rootsByOwner.set(ownerProject, root);
  ownersByRoot.set(root, ownerProject);
  return root;
}

function projectFor(
  projects: Map<string, ProjectProjection>,
  root: string,
  ownerProject: string
): ProjectProjection {
  const project = projects.get(root);
  if (project !== undefined) {
    if (project.ownerProject !== ownerProject) {
      throw new Error(
        `Habitat Nx projection rejected root '${root}': owners '${project.ownerProject}' and '${ownerProject}' collide.`
      );
    }
    return project;
  }

  const created = {
    ownerProject,
    applicationManifests: new Set<string>(),
    compatibilityManifests: new Set<string>(),
    targets: {},
  };
  projects.set(root, created);
  return created;
}

function requireMatchedManifest(
  path: string,
  authorityFiles: ReadonlySet<string> | undefined,
  subject: string
): string {
  const manifestPath = normalizeWorkspacePath(path);
  if (authorityFiles && !authorityFiles.has(manifestPath)) {
    throw new Error(
      `Habitat Nx projection rejected ${subject}: manifest '${manifestPath}' is outside the matched authority files.`
    );
  }
  return manifestPath;
}

function addLeafTarget(
  project: ProjectProjection,
  targetName: string,
  target: TargetConfiguration
): void {
  if (Object.hasOwn(project.targets, targetName)) {
    throw new Error(
      `Habitat Nx projection rejected duplicate target '${project.ownerProject}:${targetName}'.`
    );
  }
  project.targets[targetName] = target;
}

function projectionSource(project: ProjectProjection): string {
  const applicationManifest = [...project.applicationManifests].sort(compareText)[0];
  if (applicationManifest !== undefined) return applicationManifest;

  const compatibilityManifest = [...project.compatibilityManifests].sort(compareText)[0];
  if (compatibilityManifest === undefined) {
    throw new Error(
      `Habitat Nx projection rejected owner '${project.ownerProject}': projected targets have no manifest.`
    );
  }
  return compatibilityManifest;
}

function requireApplicationInstance(
  application: ResolvedApplication,
  instances: ReadonlyMap<string, ResolvedInstance>
): ResolvedInstance {
  const instance = instances.get(application.instanceId);
  if (!instance) {
    throw new Error(
      `Habitat Nx projection rejected application '${application.ruleId}': instance '${application.instanceId}' is absent.`
    );
  }

  const mismatches = [
    instance.ownerProject === application.ownerProject
      ? undefined
      : `owner '${application.ownerProject}' does not match '${instance.ownerProject}'`,
    instance.blueprint === application.blueprint
      ? undefined
      : `blueprint '${application.blueprint}' does not match '${instance.blueprint}'`,
    instance.blueprintVersion === application.blueprintVersion
      ? undefined
      : `blueprint version '${application.blueprintVersion}' does not match '${instance.blueprintVersion}'`,
    normalizeWorkspacePath(instance.manifestPath) ===
    normalizeWorkspacePath(application.manifestPath)
      ? undefined
      : `manifest '${application.manifestPath}' does not match '${instance.manifestPath}'`,
  ].filter((mismatch): mismatch is string => mismatch !== undefined);

  if (mismatches.length > 0) {
    throw new Error(
      `Habitat Nx projection rejected instance '${instance.id}': ${mismatches.join("; ")}.`
    );
  }

  return instance;
}

function indexInstances(instances: readonly ResolvedInstance[]): Map<string, ResolvedInstance> {
  const indexed = new Map<string, ResolvedInstance>();
  for (const instance of instances) {
    if (indexed.has(instance.id)) {
      throw new Error(`Habitat Nx projection rejected duplicate instance '${instance.id}'.`);
    }
    indexed.set(instance.id, instance);
  }
  return indexed;
}

function applicationTargetName(application: ResolvedApplication): string {
  return `habitat:application:${application.instanceId}:${application.ruleId}`;
}

function compatibilityTargetName(rule: CompatibilityRule): string {
  return `habitat:rule:${rule.ruleId}`;
}

function applicationTarget(
  application: ResolvedApplication,
  runtimeInputs: HabitatNxBinding["runtimeInputs"]
): TargetConfiguration {
  return {
    command: `${HABITAT_EXECUTABLE} check --instance ${application.instanceId} --rule ${application.ruleId}`,
    cache: true,
    parallelism: false,
    inputs: applicationInputs(application, runtimeInputs),
    outputs: [],
    options: { cwd: "{workspaceRoot}" },
    metadata: {
      description: `Check Habitat application ${application.instanceId}/${application.ruleId}`,
    },
  };
}

function compatibilityTarget(
  rule: CompatibilityRule,
  runtimeInputs: HabitatNxBinding["runtimeInputs"]
): TargetConfiguration {
  return {
    command: `${HABITAT_EXECUTABLE} check --rule ${rule.ruleId}`,
    cache: true,
    parallelism: false,
    inputs: compatibilityInputs(rule, runtimeInputs),
    outputs: [],
    options: { cwd: "{workspaceRoot}" },
    metadata: { description: `Check Habitat compatibility rule ${rule.ruleId}` },
  };
}

function ownerTarget(
  ownerProject: string,
  inputs: TargetConfiguration["inputs"],
  cache: boolean,
  hasCompatibility: boolean,
  options?: ReturnType<typeof ownerOptions>
): TargetConfiguration {
  if (!PORTABLE_OWNER_PROJECT.test(ownerProject)) {
    throw new Error(
      `Habitat Nx projection rejected owner '${ownerProject}': identity is not portable as an Nx command argument.`
    );
  }
  return {
    ...(options
      ? { executor: "@habitat-ai/cli:check-policy", options }
      : {
          command: `${HABITAT_EXECUTABLE} check --owner ${ownerProject}`,
          options: { cwd: "{workspaceRoot}" },
        }),
    cache,
    parallelism: false,
    inputs,
    outputs: [],
    metadata: {
      description: hasCompatibility
        ? `Check resolved Habitat policy owned by ${ownerProject}`
        : `Check resolved Habitat applications owned by ${ownerProject}`,
    },
  };
}

function ownerInputs(
  targets: Readonly<Record<string, TargetConfiguration>>,
  runtimeInputs: HabitatNxBinding["runtimeInputs"]
): TargetConfiguration["inputs"] {
  const ownerRuntimeInputs = new Set<TargetInput>(runtimeInputs);
  const corpusInputs = new Set<string>();
  const explicit = new Set<string>();
  const inclusive = new Set<string>();
  for (const target of Object.values(targets)) {
    for (const input of target.inputs ?? []) {
      if (ownerRuntimeInputs.has(input)) continue;
      if (typeof input === "string") corpusInputs.add(input);
      else if ("fileset" in input && !("dependencies" in input) && !input.always) {
        if (input.includeIgnored) inclusive.add(input.fileset);
        else explicit.add(input.fileset);
      } else ownerRuntimeInputs.add(input);
    }
  }
  return [
    ...ownerRuntimeInputs,
    ...[...corpusInputs].sort(compareText),
    ...filesets(explicit),
    ...ignoredInclusiveFilesets(inclusive),
  ];
}

function filesets(paths: ReadonlySet<string>) {
  return [...paths].sort(compareText).map((fileset) => ({ fileset }));
}

function literalPath(path: string): string {
  return `{workspaceRoot}/${escapeGlob(normalizeWorkspacePath(path))}`;
}

function applicationInputs(
  application: ResolvedApplication,
  runtimeInputs: HabitatNxBinding["runtimeInputs"]
): TargetConfiguration["inputs"] {
  const files = new Set<string>(HABITAT_CATALOG_PATHS.map(workspaceInput));
  const inputs: TargetInput[] = [...runtimeInputs];

  const exact = new Set<string>();
  if (application.runner.name === "grit") {
    inputs.push(GRIT_INPUT);
    for (const entry of application.runner.acquisition.entries) {
      if (entry.source.kind === "root-pattern") {
        files.add(workspaceInput(entry.path));
      } else if (entry.kind === "file") {
        exact.add(literalPath(entry.path));
      } else {
        addSubjectInputs(files, entry.path, entry.kind);
      }
    }
  } else {
    for (const binding of application.runner.rootBindings) {
      if (binding.path !== undefined) addSubjectInputs(files, binding.path, binding.kind);
    }
  }

  return [...inputs, ...[...files].sort(), ...localInputs(application, exact)];
}

function compatibilityInputs(
  rule: CompatibilityRule,
  runtimeInputs: HabitatNxBinding["runtimeInputs"]
): TargetConfiguration["inputs"] {
  const files = new Set<string>(HABITAT_CATALOG_PATHS.map(workspaceInput));
  const inputs: TargetInput[] = [...runtimeInputs];
  files.add(workspaceInput(".habitat/**"));
  const entries = rule.runner.name === "grit" ? rule.runner.acquisition.entries : [];
  const bounded = entries.length > 0 && entries.every((entry) => entry.path !== ".");
  const explicit = new Set<string>();
  // A named input can redirect a bare string. Pin both the bounded roots
  // and the manifest that determines which of their files Catalog selects.
  if (bounded) explicit.add(literalPath(rule.manifestPath));
  else files.add(workspaceInput(rule.manifestPath));
  // Catalog intersects coverage with acquisition. Only structure and workspace
  // rules need the selector itself as an Nx input. Keep validating every path.
  for (const pattern of rule.coveragePatterns) {
    const input = workspaceInput(pattern);
    if (!bounded) files.add(input);
  }
  if (rule.runner.name === "grit") {
    inputs.push(GRIT_INPUT);
    for (const entry of entries) {
      if (entry.kind === "directory" && entry.path === ".") continue;
      if (!bounded) {
        addSubjectInputs(files, entry.path, entry.kind);
        continue;
      }
      const root = literalPath(entry.path);
      explicit.add(root);
      if (entry.kind === "directory") explicit.add(`${root}/**/*`);
    }
  }

  return [...inputs, ...[...files].sort(compareText), ...filesets(explicit), ...localInputs(rule)];
}

function ignoredInclusiveFilesets(paths: ReadonlySet<string>) {
  return [...paths].sort(compareText).map((fileset) => ({ fileset, includeIgnored: true }));
}

// Only exact local policy files and direct file subjects bypass ignores.
function localInputs(rule: ResolvedApplication | CompatibilityRule, paths = new Set<string>()) {
  const { runner } = rule;
  const asset = runner.name === "grit" ? runner.pattern : runner.structure;
  if (asset.provenance.kind === "local") paths.add(literalPath(asset.relativePath));
  if ("baseline" in rule) {
    if (rule.baseline.provenance.kind === "local")
      paths.add(literalPath(rule.baseline.relativePath));
  } else if (rule.provenance.kind === "local") {
    paths.add(literalPath(rule.provenance.relativePath));
  }
  return ignoredInclusiveFilesets(paths);
}

function addSubjectInputs(target: Set<string>, path: string, kind: "directory" | "file"): void {
  const exact = workspaceInput(path);
  if (kind === "directory" && path === ".") {
    target.add("{workspaceRoot}/**/*");
    return;
  }
  target.add(exact);
  if (kind === "directory") target.add(`${exact}/**/*`);
}

function workspaceInput(path: string): string {
  const normalized = normalizeWorkspacePath(path);
  return normalized === "." ? "{workspaceRoot}" : `{workspaceRoot}/${normalized}`;
}

function projectRootFor(manifestPath: string): string {
  const root = posix.dirname(manifestPath);
  return root === "" ? "." : root;
}

function normalizeWorkspacePath(path: string): string {
  const slashPath = path.replaceAll("\\", "/");
  if (posix.isAbsolute(slashPath) || /^[A-Za-z]:\//.test(slashPath)) {
    throw new Error(`Habitat Nx projection requires a workspace-relative path: '${path}'.`);
  }

  const normalized = posix.normalize(slashPath).replace(/^\.\//, "");
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`Habitat Nx projection path escapes the workspace: '${path}'.`);
  }
  return normalized === "" ? "." : normalized;
}

function rejectedCatalogError(result: Extract<ResolveCatalogResult, { _tag: "Rejected" }>): Error {
  return new Error(
    `Habitat catalog resolution rejected during Nx projection: ${JSON.stringify(result.issues)}`
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
