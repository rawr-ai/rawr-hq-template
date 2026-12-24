import type { ExecutorContext } from "@nx/devkit";
import { checkOwnerForWorkspace } from "../application.js";
import { checkOutcome, type OwnerOptions } from "../nx/owner-check.js";
import { workspaceOptions } from "../nx/workspace.js";

export default async function checkPolicy(options: OwnerOptions, context: ExecutorContext) {
  const owner = context.projectName;
  if (!owner) throw new Error("Select one Habitat owner through its Nx check:policy target.");
  const outcome = await checkOwnerForWorkspace(workspaceOptions(context.root), owner);
  console.log(JSON.stringify(outcome, null, 2));
  const errors = checkOutcome(owner, options, outcome);
  for (const error of errors) console.error(error);
  return { success: !errors.length };
}
