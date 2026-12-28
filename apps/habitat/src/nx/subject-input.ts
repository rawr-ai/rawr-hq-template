import { readFileSync } from "node:fs";
import { observeCatalogForWorkspace } from "../application.js";
import { cliPackageRoot } from "../product-version.js";
import { gritInput } from "./grit-input.js";
import type { Selection } from "./policy-inputs.js";

/** One private Bun invocation observes the executable and all Git-derived subjects. */
const { grit, selectors }: { grit: boolean; selectors: Selection[] } = JSON.parse(
  readFileSync(0, "utf8")
);
const binary = grit ? await gritInput().catch(() => null) : null;
const subjects = selectors.length
  ? await observeCatalogForWorkspace(
      { appRoot: cliPackageRoot(), workspaceRoot: process.cwd() },
      selectors
    ).catch(() => selectors.map(() => null))
  : [];
process.stdout.write(JSON.stringify([binary, ...subjects]));
