import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExecutorContext } from "@nx/devkit";
import { confirmWorkspaceCheck, isWorkspaceCheck } from "../nx/check-run.js";
import { projectCatalogOwners, requireCatalog } from "../nx/projection.js";
import { comparePolicy, policyFile, readPolicy, resolvedPolicy } from "../nx/required-policy.js";
import { verifyBoundaries } from "../nx/verify-boundaries.js";
import { type ExpectedOwner, verifyGraph, verifyPrivateProjects } from "../nx/verify-graph.js";
import { readCatalog, runtimeInputs } from "../nx/workspace.js";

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
  const result = await readCatalog(root, { placement: true });
  const catalog = requireCatalog(result);
  const errors = comparePolicy(required, resolvedPolicy(root, catalog, required));
  if (!errors.length && result._tag === "Resolved") {
    const projects = projectCatalogOwners(
      catalog,
      runtimeInputs(root, context.nxJsonConfiguration),
      required
    );
    const boundaries = await verifyBoundaries(
      root,
      projectGraph,
      required.owners.map((row) => row.owner),
      result.placementIssues ? [] : result.sourceCandidates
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
  if (result._tag === "Resolved") {
    if (result.privateSources)
      errors.push(...verifyPrivateProjects(projectGraph, result.privateSources));
    for (const issue of result.placementIssues ?? [])
      errors.push(`${issue.path}: ${issue.message}`);
    if (result.placementTruncation) errors.push(result.placementTruncation.message);
  }
  for (const error of errors) console.error(error);
  if (errors.length) return { success: false };
  await confirmWorkspaceCheck(required.owners.length);
  return { success: true };
}
