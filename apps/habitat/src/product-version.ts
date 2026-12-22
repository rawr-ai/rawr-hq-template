import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const EXACT_SEMVER_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Resolves this CLI package through its own export, independent of bundled chunk placement. */
export function cliPackageRoot(): string {
  return dirname(createRequire(import.meta.url).resolve("@habitat-ai/cli/package.json"));
}

/** Source generated package pins from the same manifest Bun installed for this CLI. */
export function installedGeneratorVersions() {
  const manifest = JSON.parse(readFileSync(join(cliPackageRoot(), "package.json"), "utf8")) as {
    readonly version?: unknown;
    readonly dependencies?: Readonly<Record<string, unknown>>;
  };
  const version = manifest.dependencies?.["@habitat-ai/sdk"];
  if (
    typeof version !== "string" ||
    !EXACT_SEMVER_PATTERN.test(version) ||
    version !== manifest.version
  ) {
    throw new Error(
      "Installed @habitat-ai/cli and @habitat-ai/sdk must use one identical exact semantic version."
    );
  }
  function pin(name: string): string {
    const value = manifest.dependencies?.[name];
    if (typeof value !== "string" || !EXACT_SEMVER_PATTERN.test(value)) {
      throw new Error(`Installed @habitat-ai/cli must pin an exact version of ${name}.`);
    }
    return value;
  }
  const orpc = pin("@orpc/contract");
  if (pin("@orpc/server") !== orpc || pin("@orpc/effect") !== orpc) {
    throw new Error("Installed @habitat-ai/cli must use one exact @orpc version.");
  }
  return {
    service: {
      "@habitat-ai/sdk": version,
      "@orpc/contract": orpc,
      "@orpc/server": orpc,
      typebox: pin("typebox"),
    },
    cliVersion: version,
    effectVersion: pin("effect"),
    oclifVersion: pin("@oclif/core"),
  };
}
