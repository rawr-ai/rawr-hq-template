import { observeCatalogForWorkspace } from "../application.js";
import { cliPackageRoot } from "../product-version.js";

/** Private Nx runtime input. One Catalog request owns the observation and all subject reads. */
export function subjectInput(encoded: string) {
  return observeCatalogForWorkspace(
    { appRoot: cliPackageRoot(), workspaceRoot: process.cwd() },
    JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))
  );
}
