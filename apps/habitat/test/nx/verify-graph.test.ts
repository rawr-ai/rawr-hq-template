import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutorContext, TargetConfiguration, Task } from "@nx/devkit";
import { expect, it, onTestFinished } from "vitest";
import {
  biomeVersion,
  effectTarget,
  presetBoundaryInputs,
  presetLintTarget,
  standardNamedInputs,
} from "../../src/nx/repository-preset.js";
import { verifyGraph, verifyPrivateProjects } from "../../src/nx/verify-graph.js";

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
    root: "/virtual",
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
const cachedLint = "Disable caching for habitat:lint.";
const narrowedLint =
  "Restore {workspaceRoot}/**/* in inputs for habitat:lint and remove exclusions.";
it.each([
  { cache: "target", narrowed: true, reasons: [cachedLint, narrowedLint] },
  { cache: "target", narrowed: false, reasons: [cachedLint] },
  { cache: "task", narrowed: false, reasons: [cachedLint] },
  { cache: "off", narrowed: true, reasons: [narrowedLint] },
])(
  "offers one lint repair preview for cache=$cache, narrowed=$narrowed",
  ({ cache, narrowed, reasons }) => {
    const { context } = fixture();
    const lint = context.projectGraph!.nodes.habitat.data.targets!.lint;
    lint.cache = cache === "target";
    context.taskGraph!.tasks["habitat:lint"].cache = cache === "task";
    if (narrowed) lint.inputs = ["{workspaceRoot}/**/*.ts"];
    const errors = verifyGraph(context, new Map());
    expect(errors).toEqual([...reasons, expect.any(String)]);
    const hint = errors.at(-1)!;
    expect(hint).toContain(`@biomejs/biome@${biomeVersion}`);
    expect(hint.split("\n")).toContain(
      "bunx --no-install nx generate @habitat-ai/cli:init --checks-only --dry-run"
    );
    expect(hint).toContain("conflict");
    expect(hint).toContain("bun run check");
  }
);

it("omits the lint repair preview for an unrelated lint command or cached verifier", () => {
  const { context } = fixture();
  const targets = context.projectGraph!.nodes.habitat.data.targets!;
  targets.check.cache = true;
  targets.lint.options = { command: "custom-lint" };
  expect(verifyGraph(context, new Map())).toEqual([
    "Disable caching for habitat:check.",
    "Restore habitat:lint executor nx:run-commands and preset options. Check the selected configuration and overrides.",
  ]);
});

function boundaryFixture(fileset: string) {
  const { context, targets } = fixture();
  const inputs = targets["check:boundaries"].inputs!;
  const index = inputs.findIndex(
    (input) => typeof input !== "string" && "fileset" in input && input.fileset === fileset
  );
  expect(index).toBeGreaterThanOrEqual(0);
  expect(verifyGraph(context, owners)).toEqual([]);
  return { context, inputs, index };
}

it("accepts Nx 24.2's always-hashed ESLint file only at the required scope", () => {
  const fileset = "{workspaceRoot}/eslint.config.mjs";
  const { context, inputs, index } = boundaryFixture(fileset);
  expect(inputs[index]).toEqual({ fileset, always: true });

  const missing = ["Restore the required inputs for service:check:boundaries."];
  inputs[index] = fileset;
  expect(verifyGraph(context, owners)).toEqual(missing);
  inputs[index] = { fileset, always: false };
  expect(verifyGraph(context, owners)).toEqual(missing);
  inputs[index] = { fileset: "{projectRoot}/eslint.config.mjs", always: true };
  expect(verifyGraph(context, owners)).toEqual(missing);
  inputs[index] = { fileset, always: true, dependencies: true };
  expect(verifyGraph(context, owners)).toEqual(missing);
  inputs.splice(index, 1);
  expect(verifyGraph(context, owners)).toEqual(missing);
});

it("rejects a boundary target that drops only the input covering nested projects", () => {
  const { context, inputs, index } = boundaryFixture("{workspaceRoot}/{projectRoot}/**/*");
  inputs.splice(index, 1);
  expect(verifyGraph(context, owners)).toEqual([
    "Restore the required inputs for service:check:boundaries." +
      ' Keep "..." and include {"fileset":"{workspaceRoot}/{projectRoot}/**/*"} in nx.json targetDefaults["check:boundaries"].inputs.' +
      " If an nx:run-commands default matches this ESLint target, update that entry instead." +
      ' Project overrides can inherit with "..." or list the required inputs explicitly.',
  ]);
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
    const expected = [`Restore the required inputs for service:${target}.`];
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

function nativeProject() {
  const { context } = fixture();
  const graph = context.taskGraph!;
  const projects = context.projectGraph!.nodes;
  const required = [{ project: "manager-tools", target: "check:effect" }];
  const targets: Record<string, TargetConfiguration> = {
    check: { executor: "nx:noop" },
    "check:effect": { executor: "nx:run-commands", options: { command: "bun run check:effect" } },
  };
  projects["manager-tools"] = {
    type: "lib",
    name: "manager-tools",
    data: { root: "scripts", targets },
  };
  const add = (project: string, target: string): Task => {
    const id = project + ":" + target;
    const task = { id, target: { project, target }, overrides: {}, outputs: [], cache: true };
    graph.tasks[id] = task;
    return task;
  };
  const check = add("manager-tools", "check");
  const local = add("manager-tools", "check:effect");
  graph.dependencies[check.id] = [{ id: local.id }];
  return { context, graph, required, targets, add, check, local };
}

it("requires the scheduled local task even without a selected blueprint", () => {
  const { context, graph, required, targets, add, check, local } = nativeProject();
  const verify = () => verifyGraph(context, new Map(), required);
  expect(verify()).toEqual([]);
  delete graph.tasks[local.id];
  delete targets["check:effect"];
  // Nx drops the object edge and can redirect the string to another project.
  graph.dependencies[check.id] = [];
  expect(verify()).toEqual([expect.stringContaining(local.id)]);
  graph.dependencies[check.id].push({ id: add("check", "effect").id });
  expect(verify()).toEqual([expect.stringContaining(local.id)]);
  expect(verifyGraph(context, new Map())).toEqual([]);
});

it("requires one finite executable even when Nx preserves the name of a deleted script", () => {
  const { context, graph, required, targets, local } = nativeProject();
  const verify = () => verifyGraph(context, owners, required);
  targets["check:effect"] = { executor: "nx:noop", dependsOn: ["^build"] };
  expect(verify()).toEqual([expect.stringContaining(local.id)]);
  targets["check:effect"] = { executor: "nx:run-commands", options: { command: "bun test" } };
  expect(verify()).toEqual([]);
  local.continuous = true;
  expect(verify()).toEqual([expect.stringContaining(local.id)]);
  local.continuous = false;
  const id = local.id + ":ci";
  graph.tasks[id] = { ...local, id, target: { ...local.target, configuration: "ci" } };
  expect(verify()).toEqual([expect.stringContaining(local.id)]);
});

it("checks the package script Nx selects even when inference describes a different one", () => {
  const { context, required, targets, local } = nativeProject();
  context.root = mkdtempSync(join(tmpdir(), "habitat-task-"));
  onTestFinished(() => rmSync(context.root, { recursive: true, force: true }));
  context.projectGraph!.nodes["manager-tools"].data.root = ".";
  const verify = () => verifyGraph(context, new Map(), required);
  const missing = [expect.stringContaining(local.id)];
  const manifest = join(context.root, "package.json");
  const script = "bun run diagnostics";
  targets["check:effect"] = {
    executor: "nx:run-script",
    options: { script: "verify" },
    configurations: { ci: { script: "alternate" } },
    metadata: { scriptContent: script },
  };
  expect(verify()).toEqual(missing);
  writeFileSync(manifest, JSON.stringify({ scripts: { verify: script, alternate: "  " } }));
  expect(verify()).toEqual([]);
  local.target.configuration = "ci";
  expect(verify()).toEqual(missing);
  targets["check:effect"].metadata = { scriptContent: "  " };
  writeFileSync(manifest, JSON.stringify({ scripts: { verify: "  ", alternate: script } }));
  expect(verify()).toEqual([]);
  local.overrides = { script: "verify" };
  expect(verify()).toEqual(missing);
  delete targets["check:effect"].metadata;
  local.overrides = { script: "absent" };
  expect(verify()).toEqual(missing);
});

it("checks what nx:run-commands will run after configuration selection", () => {
  const { context, required, targets, local } = nativeProject();
  const verify = () => verifyGraph(context, owners, required);
  const task = targets["check:effect"];
  task.options = { commands: ["bun test", { command: "bun run check:effect" }] };
  task.configurations = { empty: { commands: [] } };
  expect(verify()).toEqual([]);
  local.target.configuration = "empty";
  const missing = [expect.stringContaining(local.id)];
  expect(verify()).toEqual(missing);
  delete local.target.configuration;
  local.overrides = { commands: [] };
  expect(verify()).toEqual(missing);
  local.overrides = {};
  task.options = { commands: [] };
  expect(verify()).toEqual(missing);
  task.options = { commands: [{ command: " " }] };
  expect(verify()).toEqual(missing);
  task.options = { command: ["bun", "test"] };
  expect(verify()).toEqual([]);
  task.options = { command: " " };
  expect(verify()).toEqual(missing);
  task.executor = "@example/native:verify";
  task.options = {};
  expect(verify()).toEqual([]);
});

it("follows only local grouping edges, even with a cycle or a second caller", () => {
  const { context, graph, required, targets, add, check, local } = nativeProject();
  const verify = () => verifyGraph(context, owners, required);
  const group = add("manager-tools", "quality");
  targets.quality = { executor: "nx:noop" };
  graph.dependencies[check.id] = [{ id: group.id }];
  graph.dependencies[group.id] = [{ id: check.id }, { id: local.id }];
  expect(verify()).toEqual([]);
  expect(verifyGraph(context, owners, [{ project: "manager-tools", target: "quality" }])).toEqual([
    expect.stringContaining(group.id),
  ]);
  targets.quality = { executor: "nx:run-script" };
  expect(verify()).toEqual([expect.stringContaining(local.id)]);
  graph.dependencies["service:check"].push({ id: local.id });
  graph.dependencies[check.id] = [{ id: "service:check" }];
  expect(verify()).toEqual([expect.stringContaining(local.id)]);
  graph.dependencies[check.id] = [{ id: local.id }];
  expect(verify()).toEqual([]);
});

it("verifies the effective preset diagnostics and preserves independently authored commands", () => {
  const { context, graph, targets, add, check } = nativeProject();
  const effect = add("manager-tools", "diagnostics:effect");
  const preset = [{ project: "manager-tools", preset: "diagnostics:effect" }] as const;
  const verify = () => verifyGraph(context, new Map(), preset);
  graph.dependencies[check.id].push({ id: effect.id });
  const diagnostics: TargetConfiguration = {
    ...structuredClone(effectTarget),
    options: { ...effectTarget.options, cwd: "scripts" },
    configurations: { green: { command: "node -p 1" } },
  };
  targets["diagnostics:effect"] = diagnostics;
  expect(verify()).toEqual([]);
  effect.target.configuration = "green";
  expect(verify()).toEqual([expect.stringContaining(effect.id)]);
  expect(
    verifyGraph(context, new Map(), [{ project: "manager-tools", target: "diagnostics:effect" }])
  ).toEqual([]);
  delete effect.target.configuration;
  diagnostics.defaultConfiguration = "green";
  expect(verify()).toEqual([expect.stringContaining(effect.id)]);
  delete diagnostics.defaultConfiguration;
  effect.overrides = { cwd: "other" };
  expect(verify()).toEqual([expect.stringContaining(effect.id)]);
  effect.overrides = {};
  diagnostics.inputs = ["default"];
  expect(verify()).toEqual([expect.stringContaining(effect.id)]);
  diagnostics.inputs = effectTarget.inputs;
  expect(verify()).toEqual([]);
  const names = context.nxJsonConfiguration.namedInputs!;
  names.typescriptRuntime = ["bunToolchain"];
  expect(verify()).toEqual([expect.stringContaining("namedInputs.typescriptRuntime")]);
  names.typescriptRuntime = standardNamedInputs.typescriptRuntime;
  names.bunToolchain = ["{workspaceRoot}/package.json"];
  expect(verify()).toContainEqual(
    expect.stringContaining("namedInputs.bunToolchain for " + effect.id)
  );
});

it("keeps nested providers in the resource's preset diagnostic inputs", () => {
  const { context, graph, targets, add, check } = nativeProject();
  const effect = add("manager-tools", "diagnostics:effect");
  graph.dependencies[check.id].push({ id: effect.id }, { id: "habitat:lint" });
  const rule = add("manager-tools", "check:policy");
  graph.dependencies[check.id].push({ id: rule.id });
  targets["check:policy"] = policy;
  const root = "resources/lexicon";
  const resource = context.projectGraph!.nodes["manager-tools"].data;
  resource.root = root;
  const inputs = [...effectTarget.inputs];
  targets["diagnostics:effect"] = {
    ...effectTarget,
    options: { ...effectTarget.options, cwd: root },
    inputs,
  };
  const provider = context.projectGraph!.nodes.service.data;
  provider.root = root + "/providers/primary";
  const selected = new Map([
    ["manager-tools", { root, policy, boundaries: false, blueprint: "resource" }],
    ["service", { root: provider.root, policy, boundaries: false, blueprint: "provider" }],
  ]);
  const verify = () =>
    verifyGraph(context, selected, [{ project: "manager-tools", preset: "diagnostics:effect" }]);
  const missing = [expect.stringContaining(effect.id)];
  expect(verify()).toEqual(missing);
  const glob = "{workspaceRoot}/resources/lexicon/providers/**/*.ts";
  resource.namedInputs = { providers: [glob] };
  expect(verify()).toEqual(missing);
  inputs.push("providers");
  expect(verify()).toEqual([]);
  resource.namedInputs.providers = ["{projectRoot}/providers/**/*.ts"];
  expect(verify()).toEqual(missing);
  inputs.pop();
  inputs.push(glob);
  expect(verify()).toEqual([]);
});

it("binds private applications to the live graph without requiring a scheduled target", () => {
  const { context } = fixture();
  const graph = context.projectGraph!;
  const name = "command";
  const root = "extensions/command";
  const member = `${root}/src/routes/food.tsx`;
  const verify = () => verifyPrivateProjects(graph, [{ name, root, members: [member] }]);
  const application = {
    name,
    type: "app" as const,
    data: { root, projectType: "application" as const },
  };
  const missing = [expect.stringContaining(root)];
  expect(verify()).toEqual(missing);
  graph.nodes[name] = application;
  expect(verify()).toEqual([]);
  expect(verifyGraph(context, owners)).toEqual([]);
  graph.nodes.nested = {
    ...application,
    name: "nested",
    data: { ...application.data, root: `${root}/src/routes` },
  };
  expect(verify()).toEqual([expect.stringContaining(member)]);
  graph.nodes.nested.data.root = `${root}/src/route`;
  expect(verify()).toEqual([]);
  delete graph.nodes.nested;
  graph.nodes.other = { ...application, name: "other" };
  expect(verify()).toEqual(missing);
  delete graph.nodes.other;
  graph.nodes[name] = { ...application, data: { ...application.data, root: "extensions/moved" } };
  expect(verify()).toEqual(missing);
  graph.nodes[name] = { ...application, type: "lib", data: { root, projectType: "library" } };
  expect(verify()).toEqual(missing);
  delete graph.nodes[name];
  graph.nodes.renamed = { ...application, name: "renamed" };
  expect(verify()).toEqual(missing);
});
