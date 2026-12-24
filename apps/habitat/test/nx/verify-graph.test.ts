import type { ExecutorContext, TargetConfiguration } from "@nx/devkit";
import { expect, it } from "vitest";
import {
  effectTarget,
  presetBoundaryInputs,
  presetLintTarget,
  standardNamedInputs,
} from "../../src/nx/repository-preset.js";
import { verifyGraph } from "../../src/nx/verify-graph.js";

const policy = {
  executor: "@habitat-ai/cli:check-policy",
  options: { owner: "service" },
  inputs: ["{projectRoot}/src/**/*"],
  cache: true,
  parallelism: false,
};
const owners = new Map([["service", { root: "services/example", policy, boundaries: true }]]);
function fixture() {
  const targets: Record<string, TargetConfiguration> = {
    check: { executor: "nx:noop" },
    "check:policy": { ...policy, inputs: [...policy.inputs, "extra"] },
    "check:boundaries": {
      executor: "nx:run-commands",
      options: { command: "eslint .", cwd: "services/example" },
      inputs: [...presetBoundaryInputs],
    },
    verify: { executor: "nx:run-commands", options: { command: "bun test" } },
  };
  const tooling = {
    check: { executor: "@habitat-ai/cli:verify-checks", cache: false },
    lint: { ...presetLintTarget, inputs: [...presetLintTarget.inputs], outputs: [] },
  };
  const tasks = [
    "habitat:check",
    "habitat:lint",
    "service:check",
    "service:check:policy",
    "service:check:boundaries",
    "service:verify",
  ].map((id) => {
    const [project, ...parts] = id.split(":");
    return {
      id,
      target: { project, target: parts.join(":") },
      overrides: { __overrides_unparsed__: [] },
      cache: false,
    };
  });
  const dependencies = {
    "habitat:check": [{ id: "habitat:lint" }],
    "service:check": [
      { id: "habitat:lint" },
      { id: "service:check:policy" },
      { id: "service:verify" },
      { id: "service:check:boundaries" },
    ],
  };
  const context = {
    nxJsonConfiguration: {
      namedInputs: structuredClone(standardNamedInputs),
      plugins: [
        "@habitat-ai/cli/nx-plugin",
        { plugin: "@nx/eslint/plugin", options: { targetName: "check:boundaries" } },
      ],
    },
    taskGraph: { tasks: Object.fromEntries(tasks.map((task) => [task.id, task])), dependencies },
    projectGraph: {
      nodes: {
        habitat: { data: { root: "scripts/habitat", targets: tooling } },
        service: { data: { root: "services/example", targets } },
      },
    },
  } as unknown as ExecutorContext;
  return { context, targets, dependencies };
}
it("accepts the empty foundation and an inherited check with additive inputs and native verify", () => {
  const { context } = fixture();
  expect(verifyGraph(context, new Map())).toEqual([]);
  expect(verifyGraph(context, owners)).toEqual([]);
  context.nxJsonConfiguration.plugins = [];
  expect(verifyGraph(context, new Map())).toHaveLength(2);
});
it("follows named inputs through project overrides, including object filesets", () => {
  const { context } = fixture();
  const names = structuredClone(standardNamedInputs);
  names.default.push("common");
  names.common = [{ input: "extraFiles" }];
  names.extraFiles = ["{workspaceRoot}/extra/**/*"];
  context.nxJsonConfiguration.namedInputs = names;
  expect(verifyGraph(context, owners)).toEqual([]);
  const project = context.projectGraph!.nodes.service.data;
  project.namedInputs = { extraFiles: [{ fileset: "!{projectRoot}/test/**" }] };
  expect(verifyGraph(context, owners)).toEqual([
    expect.stringContaining("namedInputs.default for service:check:boundaries"),
  ]);
});

it.each(["check:policy", "check:boundaries"])(
  "rejects a nested or object exclusion added to %s",
  (target) => {
    const { context, targets } = fixture();
    const inputs = targets[target].inputs!;
    const expected = [expect.stringContaining("required inputs for service:" + target)];
    inputs.push({ fileset: "!{projectRoot}/test/**" });
    expect(verifyGraph(context, owners)).toEqual(expected);
    inputs.pop();
    context.nxJsonConfiguration.namedInputs = {
      ...standardNamedInputs,
      reduced: ["!{projectRoot}/test/**"],
    };
    inputs.push("reduced");
    expect(verifyGraph(context, owners)).toEqual(expected);
  }
);

it("rejects narrowed named inputs and disconnected declared checks", () => {
  const { context, targets, dependencies } = fixture();
  context.nxJsonConfiguration.namedInputs = {
    ...standardNamedInputs,
    default: ["{projectRoot}/package.json"],
  };
  context.nxJsonConfiguration.targetDefaults = { "diagnostics:effect": effectTarget };
  targets["diagnostics:effect"] = effectTarget;
  targets.typecheck = { executor: "nx:noop" };
  dependencies["service:check"] = dependencies["service:check"].filter(
    (edge) => edge.id !== "service:verify"
  );
  const errors = verifyGraph(context, owners).join("\n");
  for (const reason of [
    "namedInputs.default",
    "service:verify",
    "service:diagnostics:effect",
    "service:typecheck",
  ])
    expect(errors).toContain(reason);
});
it("detects a moved edge with identical task IDs", () => {
  const { context, dependencies } = fixture();
  dependencies["habitat:check"].push(...dependencies["service:check"].splice(-1));
  expect(verifyGraph(context, owners)).toEqual([
    expect.stringContaining("service:check:boundaries"),
  ]);
});
it("rejects the selected configuration even with an intact base command", () => {
  const { context, targets } = fixture();
  targets["check:boundaries"].configurations = { green: { command: "true" } };
  const task = context.taskGraph?.tasks["service:check:boundaries"];
  if (!task) throw Error("Missing fixture");
  task.target.configuration = "green";
  expect(verifyGraph(context, owners)).toEqual([
    expect.stringContaining("service:check:boundaries"),
  ]);
});
it("rejects a policy override and a missing input", () => {
  const { context, targets } = fixture();
  targets["check:policy"].inputs = ["extra"];
  const task = context.taskGraph?.tasks["service:check:policy"];
  if (!task) throw Error("Missing fixture");
  task.overrides = { owner: "other" };
  expect(verifyGraph(context, owners)).toHaveLength(2);
});
