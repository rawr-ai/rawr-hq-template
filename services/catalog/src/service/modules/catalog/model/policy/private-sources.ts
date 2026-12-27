import type { CatalogIssue, PrivateSource } from "../dto/catalog.js";
import { isSourceModule } from "./repository-paths.js";
import { type PrivateScope, trackedNonFileAncestor } from "./structure.js";

function manifest(contents: string | undefined): Record<string, unknown> | undefined {
  if (contents === undefined) return;
  try {
    const value = JSON.parse(contents);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    return;
  }
}

function named(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Package lookup can select data, native bindings or declarations without an explicit entry. */
function implicitPackageIndex(file: string): boolean {
  return (
    file === "index.json" ||
    file === "index.node" ||
    /^index\.d\.[cm]?ts$/u.test(file) ||
    (file.slice(0, file.lastIndexOf(".")) === "index" && isSourceModule(file))
  );
}

const faces = ["exports", "main", "module", "browser", "types", "typings", "bin"];

type PrivateObservation = {
  readonly metadata: ReadonlyMap<string, string>;
  readonly files: ReadonlySet<string>;
  readonly sources: ReadonlySet<string>;
  readonly trackedNonFilePaths: ReadonlySet<string>;
  readonly origins: ReadonlyMap<string, string>;
};

/** Validate the parent even when ordinary package registration skips its entries. */
export function privateSourceEvidence(
  scopes: readonly PrivateScope[],
  observation: PrivateObservation
) {
  const { metadata, files, sources, trackedNonFilePaths, origins } = observation;
  const issues: CatalogIssue[] = [];
  const candidates: PrivateSource[] = [];
  const checked = new Set<string>();
  if (!scopes.length) return { candidates, issues, checked };
  const report = (path: string, message: string) => {
    issues.push({ code: "authority-project-placement", path, message });
  };
  const byRoot = new Map<string, { mode: PrivateScope["mode"]; members: ReadonlySet<string> }>();
  const invalid = new Set<string>();
  for (const { root, mode, members } of scopes) {
    if (byRoot.has(root)) {
      report(root + "/src", "Keep exactly one reviewed private source scope for this application.");
      invalid.add(root);
    }
    byRoot.set(root, { mode, members: new Set(members) });
  }
  for (const file of files) {
    const slash = file.lastIndexOf("/");
    const parent = file.slice(0, slash);
    if (byRoot.has(parent) && implicitPackageIndex(file.slice(slash + 1))) {
      report(file, "Remove the implicit package index from the private application root.");
      invalid.add(parent);
    }
    if (!sources.has(file)) continue;
    // An application may itself be nested below a directory named src.
    for (
      let boundary = file.indexOf("/src/");
      boundary >= 0;
      boundary = file.indexOf("/src/", boundary + 4)
    ) {
      const root = file.slice(0, boundary);
      const scope = byRoot.get(root);
      if (!scope || scope.members.has(file)) continue;
      if (scope.mode === "open" && !isSourceModule(file)) continue;
      checked.add(file);
      report(
        file,
        scope.mode === "open"
          ? `Remove this unlisted source or review and add "${file.slice(boundary + "/src/".length)}" to members in structure.toml.`
          : "Remove the unexpected private source child or review the exact membership in structure.toml."
      );
      invalid.add(root);
    }
  }
  for (const { root, members } of scopes) {
    const before = issues.length;
    for (const member of members) {
      checked.add(member);
      const ancestor = trackedNonFileAncestor(member, trackedNonFilePaths);
      if (ancestor) {
        report(
          member,
          `Git tracks ${ancestor} as a link or submodule. Restore a regular directory in Git or move this member and update structure.toml.`
        );
      } else if (!origins.has(member)) {
        report(
          member,
          "Restore this private source as a readable, canonical Git-visible file or review the revised membership."
        );
      }
    }
    const projectPath = root + "/project.json";
    const project = manifest(metadata.get(projectPath));
    const name = project?.name;
    if (
      !named(name) ||
      name.length > 250 ||
      project?.projectType !== "application" ||
      ("root" in project && project.root !== root)
    ) {
      report(
        projectPath,
        `Restore a canonical Git-visible project.json declaring a named Nx application at ${root}.`
      );
    }
    const packagePath = root + "/package.json";
    const pkg = manifest(metadata.get(packagePath));
    if (!pkg || !named(pkg.name) || pkg.private !== true) {
      report(
        packagePath,
        "Restore a canonical Git-visible package.json with a package name and private set to true."
      );
    } else {
      const directories = pkg.directories;
      const face =
        faces.find((key) => key in pkg) ??
        (directories && typeof directories === "object" && "bin" in directories
          ? "directories.bin"
          : undefined);
      if (face)
        report(
          packagePath,
          `Remove ${face} from the private application package. Private source cannot expose package entries or commands.`
        );
    }
    if (!invalid.has(root) && issues.length === before && named(name)) {
      candidates.push({ root, name, members: [...members].sort() });
    }
  }
  return { candidates, issues, checked };
}

export type PrivateSourceEvidence = ReturnType<typeof privateSourceEvidence>;
