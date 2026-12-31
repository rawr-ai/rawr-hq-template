import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  type ExecutorContext,
  type ProjectGraph,
  readJsonFile,
  type TargetConfiguration,
  type Task,
} from "@nx/devkit";
import { createProjectRootMappings, findProjectForPath } from "@nx/devkit/internal";

import {
  biomeVersion,
  coversCheckInput,
  effectTarget,
  nestedBoundaryInput,
  preservesCheckInputs,
  presetBoundaryInputs,
  presetLintTarget,
} from "./repository-preset.js";
import { type RequiredTarget, requiredTargetName } from "./required-policy.js";

export type ExpectedOwner = {
  readonly root: string;
  readonly blueprint?: string;
  readonly policy: TargetConfiguration;
  readonly boundaries: boolean;
};

function selectedOptions(declaration: TargetConfiguration, task: Task) {
  const configuration = task.target.configuration ?? declaration.defaultConfiguration;
  return {
    ...declaration.options,
    ...(configuration && declaration.configurations?.[configuration]),
  };
}

/** Nx accepts empty command lists and Bun accepts whitespace-only scripts. */
function executable(declaration: TargetConfiguration, task: Task, directory: string): boolean {
  if (!declaration.executor || declaration.executor === "nx:noop") return false;
  const { command, commands, script } = {
    ...selectedOptions(declaration, task),
    ...task.overrides,
  };
  const nonempty = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  if (declaration.executor === "nx:run-script") {
    // Inferred metadata describes the base script even when Nx selects another.
    try {
      const { scripts } = readJsonFile(join(directory, "package.json"));
      return typeof script === "string" && nonempty(scripts?.[script]);
    } catch {
      return false;
    }
  }
  if (declaration.executor !== "nx:run-commands") return true;
  if (command) return Array.isArray(command) ? command.some(nonempty) : nonempty(command);
  return Array.isArray(commands) && commands.some((item) => nonempty(item?.command ?? item));
}

/** Project identity survives task exclusion. A private source declaration schedules nothing. */
export function verifyPrivateProjects(
  graph: ProjectGraph,
  declarations: readonly {
    readonly name: string;
    readonly root: string;
    readonly members: readonly string[];
  }[]
): string[] {
  if (!declarations.length) return [];
  const roots = createProjectRootMappings(graph.nodes);
  const counts = new Map<string, number>();
  for (const { data } of Object.values(graph.nodes)) {
    counts.set(data.root, (counts.get(data.root) ?? 0) + 1);
  }
  const errors: string[] = [];
  for (const { name, root, members } of declarations) {
    const node = graph.nodes[name];
    if (
      counts.get(root) !== 1 ||
      node?.name !== name ||
      node.data.root !== root ||
      node.data.projectType !== "application" ||
      node.type !== "app"
    ) {
      errors.push(
        `Restore exactly one Nx application named ${name} at ${root} for its private source.`
      );
      continue;
    }
    for (const member of members) {
      const owner = findProjectForPath(member, roots);
      if (owner !== name) {
        errors.push(
          `Nx assigns ${member} to ${owner ?? "no project"}. Move it under ${name} or correct the project roots and review the private source list.`
        );
        break;
      }
    }
  }
  return errors;
}

/** Inspect the dependencies Nx actually scheduled, including selected configurations. */
export function verifyGraph(
  context: ExecutorContext,
  expected: ReadonlyMap<string, ExpectedOwner>,
  requiredTargets: readonly RequiredTarget[] = []
): string[] {
  const { taskGraph, projectGraph, nxJsonConfiguration } = context;
  if (!taskGraph || !projectGraph)
    return ["Run the full check through Nx with both graphs available."];
  const errors: string[] = [];
  const plugins = nxJsonConfiguration.plugins ?? [];
  if (!plugins.includes("@habitat-ai/cli/nx-plugin")) {
    errors.push("Restore @habitat-ai/cli/nx-plugin in nx.json.");
  }
  if (
    !plugins.some(
      (plugin) =>
        typeof plugin !== "string" &&
        plugin.plugin === "@nx/eslint/plugin" &&
        isDeepStrictEqual(plugin.options, { targetName: "check:boundaries" })
    )
  ) {
    errors.push("Restore @nx/eslint/plugin with targetName check:boundaries in nx.json.");
  }

  const { tasks, dependencies } = taskGraph;
  const { nodes } = projectGraph;
  const scheduled = Object.values(tasks);
  function requireTask(
    project: string,
    target: string,
    required?: TargetConfiguration
  ): Task | undefined {
    const id = `${project}:${target}`;
    const matches = scheduled.filter(
      (task) => task.target.project === project && task.target.target === target
    );
    const task = matches[0];
    const declaration = nodes[project]?.data?.targets?.[target];
    if (!task || matches.length !== 1 || !declaration) {
      errors.push(
        `Restore one scheduled ${id} task in the full check. Inspect bunx --no-install nx show project ${project} --json and its check.dependsOn.`
      );
      return;
    }
    if (task.continuous || declaration.continuous)
      errors.push(`Disable continuous execution for ${id}.`);
    if (!required) return task;

    const options = selectedOptions(declaration, task);
    const overridden = Object.entries(task.overrides ?? {}).some(
      ([key, value]) => key !== "__overrides_unparsed__" || !isDeepStrictEqual(value, [])
    );
    if (
      declaration.executor !== required.executor ||
      !isDeepStrictEqual(options, required.options ?? {}) ||
      overridden
    ) {
      errors.push(
        `Restore ${id} executor ${required.executor} and preset options. Check the selected configuration and overrides.`
      );
    }
    if (required.parallelism === false && (task.parallelism || declaration.parallelism !== false)) {
      errors.push(`Restore parallelism: false for ${id}.`);
    }
    const cached = required.cache === false && (task.cache || declaration.cache);
    if (cached) errors.push(`Disable caching for ${id}.`);
    const named = {
      ...nxJsonConfiguration.namedInputs,
      ...nodes[project].data.namedInputs,
    };
    for (const key of ["default", "bunToolchain", "typescriptRuntime"] as const) {
      const needed =
        required.inputs?.includes(key) ||
        (key === "bunToolchain" && required.inputs?.includes("typescriptRuntime"));
      if (needed && !coversCheckInput(key, named))
        errors.push(
          `Restore namedInputs.${key} for ${id} in nx.json or its project configuration.`
        );
    }
    const narrowed = !preservesCheckInputs(required.inputs ?? [], declaration.inputs ?? [], named);
    if (narrowed) {
      let message =
        id === "habitat:lint"
          ? `Restore ${presetLintTarget.inputs[0]} in inputs for ${id} and remove exclusions.`
          : `Restore the required inputs for ${id}.`;
      if (
        target === "check:boundaries" &&
        !declaration.inputs?.some((input) => isDeepStrictEqual(input, nestedBoundaryInput))
      ) {
        message +=
          ` Keep "..." and include ${JSON.stringify(nestedBoundaryInput)} in nx.json targetDefaults["check:boundaries"].inputs.` +
          " If an nx:run-commands default matches this ESLint target, update that entry instead." +
          ' Project overrides can inherit with "..." or list the required inputs explicitly.';
      }
      errors.push(message);
    }
    if (id === "habitat:lint" && (cached || narrowed))
      errors.push(
        `Check that devDependencies pins @biomejs/biome@${biomeVersion}. Preview the repair with\n` +
          "bunx --no-install nx generate @habitat-ai/cli:init --checks-only --dry-run\n" +
          "Resolve any conflicts first. Keep custom CI, extra inputs, commands and Biome settings. To apply, rerun without --dry-run. Then run `bun run check`."
      );
    return task;
  }

  function requireEdge(check: Task | undefined, dependency: Task | undefined, allowGroups = false) {
    if (!check || !dependency) return;
    // Only local, finite no-ops can group an authored check. The Set also bounds cycles.
    const pending = new Set([check.id]);
    for (const parent of pending) {
      for (const { id } of dependencies[parent] ?? []) {
        if (id === dependency.id) return;
        if (!allowGroups) continue;
        const task = tasks[id];
        if (!task || task.continuous || task.target.project !== check.target.project) continue;
        const group = nodes[task.target.project]?.data.targets?.[task.target.target];
        if (group?.executor === "nx:noop" && !group.continuous) pending.add(id);
      }
    }
    const edge = {
      target: dependency.target.target,
      ...(dependency.target.project !== check.target.project && {
        projects: [dependency.target.project],
      }),
    };
    errors.push(
      `Restore ${dependency.id}. Add ${JSON.stringify(edge)} to dependsOn for ${check.id}.`
    );
  }

  if (projectGraph.nodes.habitat?.data.root !== "scripts/habitat")
    errors.push("Restore habitat at scripts/habitat.");
  const verifier = requireTask("habitat", "check", {
    executor: "@habitat-ai/cli:verify-checks",
    cache: false,
  });
  const lint = requireTask("habitat", "lint", {
    ...presetLintTarget,
    inputs: [...presetLintTarget.inputs],
    outputs: [],
  });
  requireEdge(verifier, lint);
  const projects = new Map<string, Map<string, RequiredTarget>>();
  for (const name of expected.keys()) projects.set(name, new Map());
  for (const row of requiredTargets) {
    const entries = projects.get(row.project) ?? new Map<string, RequiredTarget>();
    entries.set(requiredTargetName(row), row);
    projects.set(row.project, entries);
  }
  for (const [name, entries] of projects) {
    const owner = expected.get(name);
    const project = nodes[name]?.data;
    const check = requireTask(name, "check");
    const direct = new Set<string>();
    if (owner) {
      if (project?.root !== owner.root) errors.push(`Restore ${name} at ${owner.root}.`);
      requireEdge(check, lint);
      requireEdge(check, requireTask(name, "check:policy", owner.policy));
      if (owner.boundaries) {
        requireEdge(
          check,
          requireTask(name, "check:boundaries", {
            executor: "nx:run-commands",
            options: { command: "eslint .", cwd: owner.root },
            inputs: presetBoundaryInputs,
          })
        );
      }
      for (const target of ["typecheck", "verify"]) {
        if (project?.targets?.[target]) direct.add(target);
      }
      const diagnostics = project?.targets?.["diagnostics:effect"];
      if (
        diagnostics?.executor === effectTarget.executor &&
        diagnostics.options?.command === effectTarget.options.command &&
        isDeepStrictEqual(nxJsonConfiguration.targetDefaults?.["diagnostics:effect"], effectTarget)
      )
        direct.add("diagnostics:effect");
    }
    for (const target of new Set([...direct, ...entries.keys()])) {
      const entry = entries.get(target);
      const preset = entry ? "preset" in entry : target === "diagnostics:effect";
      const task = requireTask(
        name,
        target,
        preset
          ? {
              ...effectTarget,
              options: { ...effectTarget.options, cwd: project?.root },
            }
          : undefined
      );
      const declaration = project?.targets?.[target];
      if (!task || !declaration) continue;
      if (entry && !preset && !executable(declaration, task, join(context.root, project.root))) {
        errors.push(
          `Restore an executable script or executor for ${name}:${target}. A no-op can only group checks.`
        );
      }
      // Nx excludes nested project files from a resource's {projectRoot} input.
      if (
        preset &&
        owner?.blueprint === "resource" &&
        [...expected.values()].some(
          (other) =>
            other.blueprint === "provider" && other.root.startsWith(owner.root + "/providers/")
        )
      ) {
        const files = `{workspaceRoot}/${owner.root}/providers/**/*.ts`;
        const named = { ...nxJsonConfiguration.namedInputs, ...project.namedInputs };
        if (
          !declaration.inputs?.some(
            (input) =>
              input === files || (typeof input === "string" && named[input]?.includes(files))
          )
        )
          errors.push(`Restore ${files} in the inputs for ${name}:${target}.`);
      }
      requireEdge(check, task, !preset && !direct.has(target));
    }
  }
  return [...new Set(errors)];
}
