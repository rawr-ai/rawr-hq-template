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

/** Probe a missing spelling even when the filesystem folds the case of a directory. */
export function isVendorAddress(target: string) {
  if (!/(?:^|\/)vendor(?:\/|$)/iu.test(target)) return false;
  const segments = target.toLowerCase().split("/");
  return segments.find((part) => excludedRepositoryDirectorySegments.has(part)) === "vendor";
}

/** Only the canonical exclusion prevents an enclosing project from owning a file. */
export function isVendorModule(target: string) {
  return isSourceModule(target) && /(?:^|\/)vendor\//u.test(target) && isVendorAddress(target);
}
