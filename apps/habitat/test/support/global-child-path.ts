import path from "node:path";

const PACKAGE_BIN = `${path.sep}node_modules${path.sep}.bin`;

/**
 * Builds the PATH for a child of an isolated Bun global install.
 *
 * The fixture's global bin comes first. The caller's PATH follows unchanged, so
 * Bun and Node dispatch as they do for the caller and any guard the caller
 * prepends stays ahead of real tools. Package-local `node_modules/.bin` entries
 * are dropped so a workspace executable cannot satisfy the child.
 */
export function globalChildPath(globalBin: string, callerPath = ""): string {
  const inherited = callerPath.split(path.delimiter).filter(
    (entry) =>
      entry.length > 0 &&
      !path
        .normalize(entry)
        .replace(/[\\/]+$/u, "")
        .endsWith(PACKAGE_BIN)
  );
  return [globalBin, ...inherited].join(path.delimiter);
}
