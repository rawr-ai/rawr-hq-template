import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const HABITAT_ACCEPTANCE_NPM_GUARD_DIR_ENV = "HABITAT_ACCEPTANCE_NPM_GUARD_DIR";

const PRELOAD_FILENAME = "prepublication-npm-guard.mjs";

function prependDirectoryToPath(directory: string, currentPath: string): string {
  const remainingEntries = currentPath
    .split(path.delimiter)
    .filter((entry) => entry.length > 0 && entry !== directory);
  return [directory, ...remainingEntries].join(path.delimiter);
}

function mergeNodeOptions(existingNodeOptions: string | undefined, preloadOption: string): string {
  const existing = existingNodeOptions?.trim() ?? "";
  if (existing.length === 0) return preloadOption;
  if (existing.split(/\s+/u).includes(preloadOption)) return existing;
  return `${preloadOption} ${existing}`;
}

/**
 * Builds the scoped prepublication-only environment for Nx migration commands.
 * No-ops unless running in unpublished mode with an explicit
 * `HABITAT_ACCEPTANCE_NPM_GUARD_DIR`, preserving ordinary and published command
 * environments byte-for-byte.
 */
export async function preparePrepublicationMigrationGuardEnvironment(options: {
  readonly guardDir: string | undefined;
  readonly inheritedNodeOptions?: string;
  readonly inheritedPath: string;
  readonly publishedRegistryVersion: string | undefined;
  readonly runtimeDir: string;
}): Promise<NodeJS.ProcessEnv> {
  if (options.publishedRegistryVersion !== undefined) return {};
  const guardDir = options.guardDir?.trim();
  if (guardDir === undefined || guardDir.length === 0) return {};
  if (!path.isAbsolute(guardDir)) {
    throw new Error(
      `${HABITAT_ACCEPTANCE_NPM_GUARD_DIR_ENV} must be an absolute directory path: ${guardDir}`
    );
  }

  const guardStats = await stat(guardDir);
  if (!guardStats.isDirectory()) {
    throw new Error(
      `${HABITAT_ACCEPTANCE_NPM_GUARD_DIR_ENV} must point to a directory: ${guardDir}`
    );
  }

  await mkdir(options.runtimeDir, { recursive: true });
  const preloadPath = path.join(options.runtimeDir, PRELOAD_FILENAME);
  const preloadSource = [
    'import { delimiter } from "node:path";',
    `const guardDir = ${JSON.stringify(guardDir)};`,
    'const existingEntries = (process.env.PATH ?? "")',
    "  .split(delimiter)",
    "  .filter((entry) => entry.length > 0 && entry !== guardDir);",
    "process.env.PATH = [guardDir, ...existingEntries].join(delimiter);",
    "",
  ].join("\n");
  await writeFile(preloadPath, preloadSource, "utf8");

  const preloadOption = `--import=${pathToFileURL(preloadPath).href}`;
  return {
    NODE_OPTIONS: mergeNodeOptions(options.inheritedNodeOptions, preloadOption),
    PATH: prependDirectoryToPath(guardDir, options.inheritedPath),
  };
}
