import { globSync } from "node:fs";
import { posix, win32 } from "node:path";

import { readJson, type Tree } from "@nx/devkit";

/** Bun expands directories in package.json independently of Git, Nx and Lerna.
 * An explicit path remains a member even if a negative glob also matches it.
 */
export function bunWorkspaces(patterns: readonly string[]) {
  const include: string[] = [];
  const exclude: string[] = [];
  for (const value of patterns) {
    const negative = value.startsWith("!");
    const pattern = (negative ? value.slice(1) : value).replace(/^\.\//u, "").replace(/\/+$/u, "");
    if (!pattern || pattern === ".") continue;
    (negative ? exclude : include).push(pattern);
  }
  function contains(directory: string) {
    return (
      include.includes(directory) ||
      (include.some((pattern) => posix.matchesGlob(directory, pattern)) &&
        !exclude.some((pattern) => posix.matchesGlob(directory, pattern)))
    );
  }
  return { include, contains };
}

/** Only inspect existing members if the preset would actually add a named package. */
export function assertAddedWorkspaceNames(
  tree: Tree,
  previous: readonly string[],
  next: readonly string[]
): void {
  const added = next.filter((pattern) => !previous.includes(pattern));
  if (!added.length) return;

  const before = bunWorkspaces(previous);
  const after = bunWorkspaces(next);
  const newNames = new Map<string, string>();
  function checkName(path: string, isNew: boolean) {
    if (!tree.isFile(path)) return;
    const name = readJson<{ name?: unknown }>(tree, path)?.name;
    if (typeof name !== "string" || name === "") return;
    const conflict = newNames.get(name);
    if (conflict !== undefined) {
      throw new Error(
        `Habitat repository preset found duplicate Bun workspace package '${name}' at '${conflict}' and '${path}'.`
      );
    }
    if (isNew) newNames.set(name, path);
  }

  // Every additional preset pattern admits one level of packages.
  for (const pattern of added.sort()) {
    const parent = pattern.slice(0, -"/*".length);
    for (const child of tree.children(parent).sort()) {
      const directory = `${parent}/${child}`;
      if (after.contains(directory) && !before.contains(directory)) {
        checkName(`${directory}/package.json`, true);
      }
    }
  }
  if (!newNames.size || !before.include.length) return;

  // Nx's project glob skips ignored files that Bun will still install. Include
  // staged creations and consult the Tree for deletions and updated contents.
  const patterns = before.include.map((pattern) => {
    if (
      win32.isAbsolute(pattern) ||
      pattern.includes("\\") ||
      /(^|[/{,])\.\.([/},]|$)/u.test(pattern)
    ) {
      throw new Error(`Cannot verify a workspace pattern outside the repository: '${pattern}'.`);
    }
    return `${pattern}/package.json`;
  });
  const paths = new Set(
    globSync(patterns, {
      cwd: tree.root,
      exclude: ["**/node_modules", "**/.git"],
    }).map((file) => file.replaceAll("\\", "/"))
  );
  for (const { path } of tree.listChanges()) {
    if (path.endsWith("/package.json")) paths.add(path);
  }
  for (const path of [...paths].sort()) {
    if (before.contains(posix.dirname(path))) checkName(path, false);
  }
}
