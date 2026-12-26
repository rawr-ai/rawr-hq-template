import type { CatalogIssue } from "../dto/catalog.js";
import type { projectPlacement } from "./placement.js";
import { excludedRepositoryDirectorySegments } from "./repository-paths.js";

export type Placement = ReturnType<typeof projectPlacement>;
type Command = { readonly name: string; readonly target: string };

export function commandIssue(path: string, message: string): CatalogIssue {
  return { code: "authority-package-command", path, message };
}

function packagePath(base: string, raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw === "" || /^(?:\/|[a-z]:)|[\\\0]/iu.test(raw)) return;
  const parts = raw.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) return;
  return base + parts.join("/");
}

/** Read only installed command fields. A script or oclif.bin is not a registration. */
export function packageCommands(
  manifest: string,
  contents: string,
  files: ReadonlySet<string>
): { commands: Command[]; issues: CatalogIssue[] } {
  const commands: Command[] = [];
  const issues: CatalogIssue[] = [];
  const report = (message: string) => issues.push(commandIssue(manifest, message));
  let pkg: unknown;
  try {
    pkg = JSON.parse(contents);
  } catch {
    report("Cannot read command registrations. Restore a valid JSON package manifest.");
    return { commands, issues };
  }
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
    report("Cannot read command registrations. Restore a package manifest object.");
    return { commands, issues };
  }

  const base = manifest.slice(0, -"package.json".length);
  const bin = "bin" in pkg ? pkg.bin : undefined;
  const directories = "directories" in pkg ? pkg.directories : undefined;
  const directory =
    directories && typeof directories === "object" && "bin" in directories
      ? directories.bin
      : undefined;
  const register = (name: string, raw: unknown) => {
    const target = packagePath(base, raw);
    if (!name || !target || target === base || (typeof raw === "string" && raw.endsWith("/"))) {
      const value = typeof raw === "string" ? raw : "invalid path";
      report(
        `Command ${name || "(unnamed)"} (${value}) needs a relative file within this package. Point bin to an app launcher.`
      );
      return;
    }
    commands.push({ name, target });
  };

  // Bun installs the explicit string or map (even an empty map) before considering a directory.
  if (typeof bin === "string" && bin !== "") {
    register("name" in pkg && typeof pkg.name === "string" ? pkg.name : "bin", bin);
  } else if (bin && typeof bin === "object" && !Array.isArray(bin)) {
    for (const [name, target] of Object.entries(bin)) register(name, target);
  } else if (directory != null) {
    const root = packagePath(base, directory);
    if (root !== undefined) {
      const prefix = root === "" || root.endsWith("/") ? root : `${root}/`;
      for (const target of files) {
        if (target.startsWith(prefix) && !target.includes("/", prefix.length)) {
          commands.push({ name: target.slice(prefix.length), target });
        }
      }
    }
    if (!commands.length) {
      report(
        `Point directories.bin (${typeof directory === "string" ? directory : "invalid path"}) to a package directory containing app launchers.`
      );
    }
  } else if (bin != null) {
    report("Use a relative app launcher or a command-to-file map for bin.");
  }
  return { commands, issues };
}

/** The first enclosing project owns this file. An outer app cannot lend its role. */
export function commandOwnerFailure(target: string, projects: Placement): string | undefined {
  const parts = target.split("/");
  if (parts.slice(0, -1).some((part) => excludedRepositoryDirectorySegments.has(part))) {
    return "generated or excluded output has no verified source owner";
  }
  for (let i = parts.length - 1; i > 0; i--) {
    const root = parts.slice(0, i).join("/");
    const owner = projects.owners.get(root);
    if (!owner) continue;
    if (!projects.appRoots.has(root)) return `${owner} at ${root} is not an admitted app`;
    if (i + 1 < parts.length && (parts[i] === "src" || parts[i] === "bin")) return;
    return `the file is outside the launcher and host source of app ${root}`;
  }
  return "no selected app owns this file";
}
