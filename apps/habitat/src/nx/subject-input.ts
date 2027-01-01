import { readFileSync } from "node:fs";
import { createClient } from "@habitat-ai/catalog-service/client";
import { localCatalogDeps } from "../../runtime/profiles/local.js";
import { runtimeSources } from "../../runtime/sources.js";
import { cliPackageRoot } from "../product-version.js";
import { gritInput } from "./grit-input.js";
import type { Selection } from "./policy-inputs.js";

async function observeSubjects(appRoot: string, workspaceRoot: string, selections: Selection[]) {
  const { memory } = runtimeSources(appRoot, workspaceRoot);
  const client = createClient({
    scope: memory["habitat.catalog.scope"],
    config: memory["habitat.catalog.config"],
    deps: await localCatalogDeps(memory),
  });
  return client.catalog.observe(selections);
}

/** One private Bun invocation observes the executable and all Git-derived subjects. */
const { grit, selectors }: { grit: boolean; selectors: Selection[] } = JSON.parse(
  readFileSync(0, "utf8")
);
const binary = grit ? await gritInput().catch(() => null) : null;
const subjects = selectors.length
  ? await observeSubjects(cliPackageRoot(), process.cwd(), selectors).catch(() =>
      selectors.map(() => null)
    )
  : [];
process.stdout.write(JSON.stringify([binary, ...subjects]));
