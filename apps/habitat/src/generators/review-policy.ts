import { isDeepStrictEqual } from "node:util";
import { logger, type Tree, writeJson } from "@nx/devkit";
import { parse } from "smol-toml";
import { effectDiagnosticsEnabled } from "../nx/repository-preset.js";
import {
  bindInstance,
  emptyPolicy,
  orderedPolicy,
  policyFile,
  type RequiredOwner,
  type RequiredTarget,
  readPolicy,
  requiredTargetName,
  resolvedPolicy,
  reviewCommand,
} from "../nx/required-policy.js";
import { resolveForWorkspace } from "../nx/workspace.js";
import { assertExistingPaths } from "./verified-writes.js";

/** Bind only manifests staged by this generator. Earlier selections may have drifted. */
export async function appendGeneratedPolicy(
  tree: Tree,
  packageDirectories: string[],
  otherDirectories: string[] = []
): Promise<void> {
  if (!tree.exists(policyFile)) return;
  assertExistingPaths(tree, policyFile);
  const previous = readPolicy(tree.read(policyFile, "utf8"));
  const catalog = await resolveForWorkspace(tree.root);
  const owners = [...previous.owners];
  const requiredTargets = [...(previous.requiredTargets ?? [])];
  const diagnostics = effectDiagnosticsEnabled(tree);
  for (const directory of [...packageDirectories, ...otherDirectories]) {
    const manifestPath = directory + "/habitat.toml";
    const declaration = tree.read(manifestPath, "utf8");
    if (!declaration) throw new Error(`Missing generated declaration at ${manifestPath}.`);
    const { id, ownerProject, blueprint, blueprintVersion } = parse(declaration);
    if (
      typeof id !== "string" ||
      typeof ownerProject !== "string" ||
      typeof blueprint !== "string" ||
      typeof blueprintVersion !== "number"
    ) {
      throw new Error(`Invalid generated selection at ${manifestPath}.`);
    }
    if (
      owners.some(
        (row) => row.owner === ownerProject || row.root === directory || row.instance?.id === id
      )
    ) {
      throw new Error(
        `Restore the prior selection for ${ownerProject} at ${directory} or inspect ${reviewCommand}.`
      );
    }
    const row = bindInstance(
      catalog,
      { id, ownerProject, blueprint, blueprintVersion, manifestPath },
      declaration
    );
    if (row.instance?.source !== "@habitat-ai/sdk")
      throw new Error(`Expected the installed SDK definition for ${ownerProject}.`);
    owners.push(row);
    if (!packageDirectories.includes(directory)) continue;

    const generated: RequiredTarget[] = [{ project: ownerProject, target: "typecheck" }];
    if (diagnostics) generated.push({ project: ownerProject, preset: "diagnostics:effect" });
    for (const task of generated) {
      const name = requiredTargetName(task);
      const prior = requiredTargets.find(
        (entry) => entry.project === ownerProject && requiredTargetName(entry) === name
      );
      if (!prior) requiredTargets.push(task);
      else if ("preset" in task && "target" in prior)
        throw new Error(
          `${ownerProject}: review the authored ${name} requirement in ${policyFile} before generating preset diagnostics.`
        );
    }
  }
  writeJson(tree, policyFile, orderedPolicy(owners, requiredTargets));
}

function describe(row: RequiredOwner) {
  const { instance, overlay, allowNoMatch } = row;
  return [
    row.owner,
    row.root,
    instance &&
      `${instance.source} ${instance.blueprint}@${instance.version} (${instance.id}) ${instance.sha256.slice(0, 12)}`,
    overlay && `overlay ${overlay.slice(0, 12)}`,
    allowNoMatch?.join(", "),
  ]
    .filter(Boolean)
    .join(" ");
}

/** Review the on-disk catalog before adopting manual selection changes. */
export default async function reviewPolicy(tree: Tree): Promise<void> {
  assertExistingPaths(tree, policyFile);
  const exists = tree.exists(policyFile);
  const previous = exists ? readPolicy(tree.read(policyFile, "utf8")) : emptyPolicy;
  if (!exists)
    logger.warn(
      `Missing ${policyFile}. Restore it from version control if previously tracked. Verify every initial owner before adoption.`
    );
  const next = resolvedPolicy(tree.root, await resolveForWorkspace(tree.root), previous);
  if (exists && isDeepStrictEqual(previous, next)) {
    logger.info("Habitat policy selections are current.");
    return;
  }
  const pending = new Map(next.owners.map((row) => [row.owner, row]));
  for (const prior of previous.owners) {
    const current = pending.get(prior.owner);
    pending.delete(prior.owner);
    if (isDeepStrictEqual(prior, current)) continue;
    logger.info("- " + describe(prior));
    if (current) logger.info("+ " + describe(current));
  }
  for (const added of pending.values()) logger.info("+ " + describe(added));
  writeJson(tree, policyFile, next);
}
