import { createRequire } from "node:module";
import { join } from "node:path";

import {
  createProjectFileMapUsingProjectGraph,
  type ProjectGraph,
  readCachedProjectGraph,
} from "@nx/devkit";

const rule = "@nx/enforce-module-boundaries";
const excluded = /(?:^|\/)(?:dist|node_modules|coverage|\.nx|\.habitat\/cache|\.tmp)\//;

type BoundaryConfig = {
  settings?: Record<string, unknown>;
  rules?: Record<string, [number, { allow?: string[] }?]>;
};

function workspaceESLint(root: string) {
  const { ESLint } = createRequire(join(root, "package.json"))("eslint") as {
    ESLint: new (options: {
      cwd: string;
    }) => {
      calculateConfigForFile(path: string): Promise<BoundaryConfig | undefined>;
    };
  };
  return new ESLint({ cwd: root });
}

export async function verifyBoundaries(
  root: string,
  graph: ProjectGraph,
  owners: readonly string[]
): Promise<{ errors: string[]; required: Set<string> }> {
  const required = new Set<string>();
  if (!owners.length) return { errors: [], required };
  const files = await createProjectFileMapUsingProjectGraph(graph);
  const errors: string[] = [];
  let eslint: ReturnType<typeof workspaceESLint> | undefined;
  for (const owner of owners) {
    for (const { file } of files[owner] ?? []) {
      if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(file) || excluded.test(file)) continue;
      required.add(owner);
      try {
        eslint ??= workspaceESLint(root);
        const config = await eslint.calculateConfigForFile(join(root, file));
        const setting = config?.rules?.[rule];
        if (
          setting?.[0] !== 2 ||
          setting[1]?.allow?.some((pattern) => ["", ".*", "^.*$", "^", "$"].includes(pattern))
        ) {
          errors.push(
            `${owner} (${file}): restore ${rule} at error severity in eslint.config.mjs and remove ignores or unrestricted allowances for this file.`
          );
        } else if (config?.settings?.["habitat/boundary-graph"] !== true) {
          errors.push(
            `${owner} (${file}): add requireBoundaryGraph() from @habitat-ai/cli/nx-check as an entry in the eslint.config.mjs array.`
          );
          break;
        }
      } catch (cause) {
        errors.push(
          `${owner} (${file}): check the workspace ESLint installation and eslint.config.mjs. ${String(cause)}`
        );
        break;
      }
    }
  }
  return { errors, required };
}

/** Include this flat config in the same array as the workspace's Nx boundary rule. */
export function requireBoundaryGraph() {
  const guard = { name: "habitat/boundary-graph", settings: { "habitat/boundary-graph": true } };
  if (process.env.NX_TASK_TARGET_TARGET !== "check:boundaries") return guard;
  const owner = process.env.NX_TASK_TARGET_PROJECT;
  if (process.env.NX_CACHE_PROJECT_GRAPH === "false") {
    throw new Error(`${owner}: unset NX_CACHE_PROJECT_GRAPH and rerun check:boundaries.`);
  }
  try {
    if (owner && readCachedProjectGraph().nodes[owner]) return guard;
  } catch (cause) {
    throw new Error(
      `${owner}: check NX_WORKSPACE_DATA_DIRECTORY and rerun check:boundaries through Nx to refresh the project graph.`,
      { cause }
    );
  }
  throw new Error(`check:boundaries: restore Nx project ${owner} and rerun through Nx.`);
}
