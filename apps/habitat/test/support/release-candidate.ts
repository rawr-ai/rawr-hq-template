import { readFileSync } from "node:fs";
import path from "node:path";

// Select the release independently of the manifests and artifacts under test.
const CANDIDATE_VERSION = "0.43.10";

export function readWorkspaceReleaseVersion(workspaceRoot: string): string {
  const cli = JSON.parse(
    readFileSync(path.join(workspaceRoot, "apps/habitat/package.json"), "utf8")
  );
  const sdk = JSON.parse(
    readFileSync(path.join(workspaceRoot, "packages/core/sdk/package.json"), "utf8")
  );
  const dependency = cli.dependencies?.["@habitat-ai/sdk"];
  if (
    cli.version !== CANDIDATE_VERSION ||
    sdk.version !== CANDIDATE_VERSION ||
    dependency !== CANDIDATE_VERSION
  ) {
    throw new Error(
      `Expected the selected pair at ${CANDIDATE_VERSION}; found CLI ${cli.version}, SDK ${sdk.version} and CLI dependency ${dependency}.`
    );
  }
  return CANDIDATE_VERSION;
}
