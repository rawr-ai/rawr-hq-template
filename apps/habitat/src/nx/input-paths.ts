import { posix } from "node:path";
import { escapeGlob } from "@nx/devkit";

export function normalizeWorkspacePath(path: string): string {
  const slashPath = path.replaceAll("\\", "/");
  if (posix.isAbsolute(slashPath) || /^[A-Za-z]:\//.test(slashPath)) {
    throw new Error(`Habitat Nx projection requires a workspace-relative path: '${path}'.`);
  }

  const normalized = posix.normalize(slashPath).replace(/^\.\//, "");
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`Habitat Nx projection path escapes the workspace: '${path}'.`);
  }
  return normalized === "" ? "." : normalized;
}

export function literalPath(path: string): string {
  return `{workspaceRoot}/${escapeGlob(normalizeWorkspacePath(path))}`;
}

// Nx treats a matching string as a named input before considering it a path.
export function filesets(paths: ReadonlySet<string>) {
  return [...paths].sort().map((fileset) => ({ fileset }));
}

export function ignoredInclusiveFilesets(paths: ReadonlySet<string>) {
  return [...paths].sort().map((fileset) => ({ fileset, includeIgnored: true }));
}
