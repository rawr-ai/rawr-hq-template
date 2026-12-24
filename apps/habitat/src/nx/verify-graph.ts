import { isDeepStrictEqual } from "node:util";

import type { ExecutorContext, TargetConfiguration, Task } from "@nx/devkit";

import {
  effectTarget,
  presetBoundaryInputs,
  presetLintTarget,
  standardNamedInputs,
} from "./repository-preset.js";

export type ExpectedOwner = {
  readonly root: string;
  readonly policy: TargetConfiguration;
  readonly boundaries: boolean;
};

/** Inspect the dependencies Nx actually scheduled, including selected configurations. */
export function verifyGraph(
  context: ExecutorContext,
  expected: ReadonlyMap<string, ExpectedOwner>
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

  const tasks = Object.values(taskGraph.tasks);
  function requireTask(
    project: string,
    target: string,
    required?: TargetConfiguration
  ): Task | undefined {
    const id = `${project}:${target}`;
    const matches = tasks.filter(
      (task) => task.target.project === project && task.target.target === target
    );
    const task = matches[0];
    const declaration = projectGraph.nodes[project]?.data.targets?.[target];
    if (!task || matches.length !== 1 || !declaration) {
      errors.push(`Restore one scheduled ${id} task in the full check.`);
      return;
    }
    if (task.continuous || declaration.continuous)
      errors.push(`Disable continuous execution for ${id}.`);
    if (!required) return task;

    const configuration = task.target.configuration ?? declaration.defaultConfiguration;
    const options = {
      ...declaration.options,
      ...(configuration && declaration.configurations?.[configuration]),
    };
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
    if (required.cache === false && (task.cache || declaration.cache))
      errors.push(`Disable caching for ${id}.`);
    for (const key of ["default", "bunToolchain"]) {
      if (!required.inputs?.includes(key)) continue;
      const actual =
        projectGraph?.nodes[project]?.data.namedInputs?.[key] ??
        nxJsonConfiguration.namedInputs?.[key];
      const needs = standardNamedInputs[key] ?? [];
      if (
        !actual ||
        needs.some(
          (input) => typeof input === "string" && !input.startsWith("!") && !actual.includes(input)
        ) ||
        actual.some(
          (input) => typeof input === "string" && input.startsWith("!") && !needs.includes(input)
        )
      )
        errors.push(
          `Restore namedInputs.${key} for ${id} in nx.json or its project configuration.`
        );
    }
    const inputs = declaration.inputs ?? [];
    if (
      required.inputs?.some(
        (input) => !inputs.some((actual) => isDeepStrictEqual(actual, input))
      ) ||
      inputs.some(
        (input) =>
          typeof input === "string" && input.startsWith("!") && !required.inputs?.includes(input)
      )
    ) {
      errors.push(`Restore the required inputs for ${id}.`);
    }
    return task;
  }

  function requireEdge(check: Task | undefined, dependency: Task | undefined) {
    if (
      check &&
      dependency &&
      !taskGraph?.dependencies[check.id]?.some((edge) => edge.id === dependency.id)
    ) {
      errors.push(`Add ${dependency.id} directly to dependsOn for ${check.id}.`);
    }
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
  for (const [name, owner] of expected) {
    if (projectGraph.nodes[name]?.data.root !== owner.root)
      errors.push(`Restore ${name} at ${owner.root}.`);
    const check = requireTask(name, "check");
    requireEdge(check, lint);
    const targets = projectGraph.nodes[name]?.data.targets;
    for (const target of ["typecheck", "verify"]) {
      if (targets?.[target]) requireEdge(check, requireTask(name, target));
    }
    const diagnostics = targets?.["diagnostics:effect"];
    if (
      diagnostics &&
      isDeepStrictEqual(nxJsonConfiguration.targetDefaults?.["diagnostics:effect"], effectTarget) &&
      diagnostics.executor === effectTarget.executor &&
      diagnostics.options?.command === effectTarget.options.command
    ) {
      requireEdge(check, requireTask(name, "diagnostics:effect"));
    }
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
  }
  return errors;
}
