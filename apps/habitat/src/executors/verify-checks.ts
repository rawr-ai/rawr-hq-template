import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExecutorContext } from "@nx/devkit";
import { confirmWorkspaceCheck, isWorkspaceCheck } from "../nx/check-run.js";
import { projectCatalogOwners } from "../nx/projection.js";
import { comparePolicy, policyFile, readPolicy, resolvedPolicy } from "../nx/required-policy.js";
import { verifyBoundaries } from "../nx/verify-boundaries.js";
import { type ExpectedOwner, verifyGraph } from "../nx/verify-graph.js";
import { resolveForWorkspace, runtimeInputs } from "../nx/workspace.js";

export default async function verifyChecks(_options: unknown, context: ExecutorContext) {
  // A focused Nx invocation deliberately has a smaller graph than a full workspace check.
  if (!isWorkspaceCheck()) return { success: true };
  const { root, projectGraph } = context;
  if (!projectGraph)
    throw new Error("Run the full check through Nx with the project graph available.");
  let contents: string;
  try {
    contents = readFileSync(join(root, policyFile), "utf8");
  } catch (cause) {
    throw new Error(`Restore ${policyFile} from version control before running the full check.`, {
      cause,
    });
  }
  const required = readPolicy(contents);
  const catalog = await resolveForWorkspace(root);
  const errors = comparePolicy(required, resolvedPolicy(root, catalog, required));
  if (!errors.length) {
    const projects = projectCatalogOwners(catalog, runtimeInputs, required);
    const boundaries = await verifyBoundaries(
      root,
      projectGraph,
      required.owners.map((row) => row.owner)
    );
    errors.push(...boundaries.errors);
    const expected = new Map<string, ExpectedOwner>();
    for (const { owner, root: projectRoot, instance } of required.owners) {
      const policy = projects.get(projectRoot)?.targets["check:policy"];
      if (!policy)
        errors.push(`${owner}: no policy projected. Restore the selected rules at ${projectRoot}.`);
      else
        expected.set(owner, {
          root: projectRoot,
          blueprint: instance?.blueprint,
          policy,
          boundaries: boundaries.required.has(owner),
        });
    }
    errors.push(...verifyGraph(context, expected, required.requiredTargets));
  }
  for (const error of errors) console.error(error);
  if (errors.length) return { success: false };
  await confirmWorkspaceCheck(required.owners.length);
  return { success: true };
}
