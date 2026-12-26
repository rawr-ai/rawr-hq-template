export const workspaceCheckPath = "scripts/habitat/check.mjs";

export function isSourceModule(path: string): boolean {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/iu.test(path);
}

/** Directory segments excluded from repository authority and compatibility Grit subjects. */
export const excludedRepositoryDirectorySegments: ReadonlySet<string> = new Set([
  ".git",
  ".nx",
  ".semantica",
  ".turbo",
  ".venv",
  "build",
  "coverage",
  "dist",
  "generated",
  "node_modules",
  "vendor",
]);

export function excludedTarget(target: string) {
  return target
    .split("/")
    .slice(0, -1)
    .some((part) => excludedRepositoryDirectorySegments.has(part));
}
