import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { Client } from "@habitat-ai/catalog-service/client";
import {
  type PreTasksExecutionContext,
  type ProjectGraph,
  parseTargetString,
  readCachedProjectGraph,
  type TargetConfiguration,
} from "@nx/devkit";
import { patchObservation } from "./lock-inputs.js";

export type Selection = Parameters<Client["catalog"]["observe"]>[0][number];

// Nx hashes these names directly. A slash keeps them outside task dotenv syntax.
export const GRIT_INPUT = { env: "HABITAT/grit" } as const;
export const GRAPH_INPUT = { env: "HABITAT/observation" } as const;
const prefix = "HABITAT/subject/";

// Nx runs the hook in a possibly long-lived plugin worker, but hashes runtime
// inputs in the caller. Either process can use its own index or excludes file.
// Never reuse observations across that boundary. The shared input never
// emits paths, file contents or a Git value.
const gitOverrides = [
  "GIT_INDEX_FILE",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_PARAMETERS",
];

// Git also accepts numbered key/value pairs. Hosts commonly supply credentials
// this way. Only transport settings are independent of working-tree membership.
function hasGitConfigOverride() {
  const count = process.env.GIT_CONFIG_COUNT;
  if (!count) return false;
  if (!/^[0-9]+$/.test(count)) return true;
  for (let i = 0; i < Number(count); i++) {
    if (
      !/^(credential|http)\./i.test(process.env[`GIT_CONFIG_KEY_${i}`] ?? "") ||
      process.env[`GIT_CONFIG_VALUE_${i}`] === undefined
    )
      return true;
  }
  return false;
}

// Check the same condition in the caller, including task-specific dotenv.
// Read names from the environment so no config value becomes shell source.
const transportOnly = `awk 'BEGIN {
  n = ENVIRON["GIT_CONFIG_COUNT"]
  if (n !~ /^[0-9]+$/) exit 1
  for (i = 0; i < n; i++)
    if (tolower(ENVIRON["GIT_CONFIG_KEY_" i]) !~ /^(credential|http)[.]/ ||
        !(("GIT_CONFIG_VALUE_" i) in ENVIRON)) exit 1
}' </dev/null`;

// A readable cached graph need not be the graph the caller scheduled. Confirm
// the inferred key set without folding unrelated files into every task hash.
function batchMarker(keys: Set<string>) {
  return (
    "HABITAT_NX_BATCH_" +
    createHash("sha256")
      .update([...keys].sort().join("\n"))
      .digest("hex")
  );
}

export function policyGuard(targets: TargetConfiguration[]) {
  const marker = batchMarker(policyKeys(targets));
  if (process.platform === "win32") {
    // Delay expansion so cmd cannot parse environment data as command text.
    const tests = [
      `if not x!${marker}!==x!HABITAT_NX_INVOCATION! set fresh=1`,
      "if defined GIT_CONFIG_COUNT set fresh=1",
      ...gitOverrides.map((key) => `if defined ${key} set fresh=1`),
    ];
    return {
      runtime: `cmd /d /v:on /c "set fresh=& ${tests.join("& ")}& if defined fresh echo !HABITAT_NX_INVOCATION! !${marker}!"`,
    };
  }
  const guards = [
    `[ "$${marker}" != "$HABITAT_NX_INVOCATION" ]`,
    ...gitOverrides.map((key) => `[ -n "\${${key}+x}" ]`),
    `{ [ -n "$HABITAT_NX_INVOCATION" ] && [ -n "$GIT_CONFIG_COUNT" ] && ! ${transportOnly}; }`,
  ];
  return {
    runtime: `if ${guards.join(" || ")}; then echo "$HABITAT_NX_INVOCATION $${marker}"; fi`,
  };
}

export function subjectInput(selection: Selection) {
  return { env: prefix + Buffer.from(JSON.stringify(selection)).toString("hex") };
}

function policyKeys(targets: TargetConfiguration[]) {
  const keys = new Set<string>();
  for (const target of targets) {
    if (!target.cache) continue;
    for (const input of target.inputs ?? []) {
      if (
        typeof input === "object" &&
        "env" in input &&
        (input.env === GRIT_INPUT.env || input.env.startsWith(prefix))
      )
        keys.add(input.env);
    }
  }
  return keys;
}

// Only narrow an explicit leaf run. Nx resolves the target (including names
// containing colons). Leave all task expansion and scheduling to Nx.
function directLeaf(graph: ProjectGraph, argv: string[]) {
  if (argv[2] !== "run" || !argv[3] || argv[3].startsWith("-")) return;
  const { project, target } = parseTargetString(argv[3], graph);
  const leaf = graph.nodes[project]?.data.targets?.[target];
  // Installed packages appear in the cached graph, but have no workspace tasks.
  const noDependencies = graph.dependencies[project]?.every(
    (edge) => graph.externalNodes?.[edge.target] !== undefined
  );
  if (
    leaf?.dependsOn?.some(
      (dep) => !(noDependencies && typeof dep === "string" && dep.startsWith("^"))
    )
  )
    return;
  return leaf;
}

/**
 * Nx captures environment assignments per hook. Keep this synchronous. Awaiting
 * between calls lets overlapping daemon requests write into each other's capture.
 * Read the inferred inputs directly, including those on transitive dependencies.
 */
export function preTasksExecution(
  _options: unknown,
  { workspaceRoot, nxJsonConfiguration, argv }: PreTasksExecutionContext
) {
  // Only the caller-side override guard observes this nonce. Healthy ordinary
  // calls retain a stable key. Keep the fallback in place until the graph is known.
  const invocation = randomUUID();
  process.env.HABITAT_NX_INVOCATION = invocation;
  process.env[GRAPH_INPUT.env] = invocation;
  if (
    process.env.NX_CACHE_PROJECT_GRAPH === "false" ||
    gitOverrides.some((key) => process.env[key] !== undefined) ||
    hasGitConfigOverride()
  )
    return;
  let keys: Set<string>;
  try {
    const graph = readCachedProjectGraph();
    const targets = Object.values(graph.nodes).flatMap((node) =>
      Object.values(node.data.targets ?? {})
    );
    // Nx may apply generator edits after this hook and before hashing.
    const { sync } = nxJsonConfiguration;
    if (
      sync?.applyChanges !== false &&
      targets.some((target) =>
        target.syncGenerators?.some((id) => !sync?.disabledTaskSyncGenerators?.includes(id))
      )
    )
      return;
    const inferred = policyKeys(targets);
    const leaf = directLeaf(graph, argv);
    keys = leaf ? policyKeys([leaf]) : inferred;
    if (!keys.size) return;
    // A hint can save reads but cannot grant reuse. If Nx schedules another
    // check, every unobserved slot still forces that check to run.
    for (const key of inferred) if (!keys.has(key)) process.env[key] = invocation;
    const observation = patchObservation(workspaceRoot);
    if (!observation) return;
    process.env[batchMarker(inferred)] = invocation;
    process.env[GRAPH_INPUT.env] = observation;
  } catch {
    // Unavailable graph or patch bytes leave the fresh invocation key in place.
    return;
  }

  const grit = keys.delete(GRIT_INPUT.env);
  const subjects = [...keys];
  let values: unknown[] = [];
  try {
    const selectors = subjects.map((key) =>
      JSON.parse(Buffer.from(key.slice(prefix.length), "hex").toString("utf8"))
    );
    const output = execFileSync(
      "bun",
      ["--no-install", "--no-env-file", "./node_modules/@habitat-ai/cli/dist/subject-input.js"],
      {
        cwd: workspaceRoot,
        input: JSON.stringify({ grit, selectors }),
        // Observation is optional. Never stall the workspace on a hung probe.
        timeout: 30_000,
        killSignal: "SIGKILL",
        encoding: "utf8",
        stdio: ["pipe", "pipe", "ignore"],
      }
    );
    const result: unknown = JSON.parse(output);
    if (Array.isArray(result) && result.length === subjects.length + 1) values = result;
  } catch {
    // A failed or truncated helper must never turn a successful check into a reusable pass.
  }
  const [binary, ...digests] = values;
  if (grit) {
    process.env[GRIT_INPUT.env] =
      typeof binary === "string" && /^[\w-]+ [a-f0-9]{64}$/.test(binary) ? binary : randomUUID();
  }
  for (const [index, key] of subjects.entries()) {
    const digest = digests[index];
    process.env[key] =
      typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest) ? digest : randomUUID();
  }
}
