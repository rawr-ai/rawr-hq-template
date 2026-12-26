import type { Path } from "effect";
import type { CatalogIssue } from "../dto/catalog.js";
import { bunSource, decodeModulePath, exportPattern } from "./module-address.js";
import type { Placement } from "./placement.js";
import { excludedTarget, isSourceModule } from "./repository-paths.js";

type Entry = {
  readonly kind: "command" | "module";
  readonly name: string;
  readonly target: string;
};

export function commandIssue(path: string, message: string): CatalogIssue {
  return { code: "authority-package-command", path, message };
}

function packagePath(base: string, raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw === "" || /^(?:\/|[a-z]:)|[\\\0]/iu.test(raw)) return;
  const parts = raw.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) return;
  return base + parts.join("/");
}

/** One package read supplies installed commands and declared import destinations. */
export function packageEntries(
  { path: manifest, checkEntries }: Placement["manifests"][number],
  contents: string,
  files: ReadonlySet<string>,
  path: Path.Path
) {
  const entries: Entry[] = [];
  const issues: CatalogIssue[] = [];
  const report = (message: string) => issues.push(commandIssue(manifest, message));
  let pkg: unknown;
  try {
    pkg = JSON.parse(contents);
  } catch {
    report("Cannot read package entries. Restore a valid JSON package manifest.");
    return { entries, issues };
  }
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
    report("Cannot read package entries. Restore a package manifest object.");
    return { entries, issues };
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
    entries.push({ kind: "command", name, target });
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
          entries.push({ kind: "command", name: target.slice(prefix.length), target });
        }
      }
    }
    if (!entries.length) {
      report(
        `Point directories.bin (${typeof directory === "string" ? directory : "invalid path"}) to a package directory containing app launchers.`
      );
    }
  } else if (bin != null) {
    report("Use a relative app launcher or a command-to-file map for bin.");
  }
  if (checkEntries) {
    for (const [name, source] of declaredModules(pkg)) {
      if (typeof source !== "string") {
        const [first, ...rest] = source.parts;
        const matches = exportPattern([base + first.slice(2), ...rest], files, source.key);
        for (const target of files) {
          if (isSourceModule(target) && matches(target) && !excludedTarget(target)) {
            entries.push({ kind: "module", name, target });
          }
        }
        continue;
      }
      if (!isSourceModule(source)) continue;
      const target = path.join(base, source).split(path.sep).join("/");
      if (path.isAbsolute(source) || target.startsWith("../") || source.includes("\0")) {
        issues.push({
          code: "authority-package-entry",
          path: manifest,
          message: `${name} targets ${source}. Use a relative entry inside the workspace owned by a production project.`,
        });
        continue;
      }
      // Warm build directories cannot supply evidence of their own source.
      if (excludedTarget(target)) continue;
      entries.push({ kind: "module", name, target });
      const implementation = bunSource(target, (file) => files.has(file));
      if (implementation) entries.push({ kind: "module", name, target: implementation });
    }
  }
  return { entries, issues };
}

/** Inspect declarations, including alternatives the current host would never choose. */
function* declaredModules(
  pkg: object
): Generator<[string, string | { key: string; parts: string[] }]> {
  for (const [name, value] of Object.entries(pkg)) {
    if (name !== "exports") {
      if (
        typeof value === "string" &&
        ["main", "module", "browser", "types", "typings"].includes(name)
      ) {
        yield [name, value];
      }
      continue;
    }
    const pending: [string, unknown, string?][] = [[name, value]];
    for (const [field, entry, pattern] of pending) {
      if (entry && typeof entry === "object") {
        for (const [key, child] of Object.entries(entry)) {
          const subpath =
            field === "exports" && key.startsWith("./") && key.split("*").length === 2;
          pending.push([`${field}[${key}]`, child, subpath ? key : pattern]);
        }
      } else if (typeof entry === "string" && entry.startsWith("./")) {
        const pathname = entry.split(/[?#]/u, 1)[0].replace(/\/{2,}/gu, "/");
        // A percent-encoded star is a filename character even under a pattern key.
        yield [
          field,
          pattern && pathname.includes("*")
            ? { key: pattern, parts: pathname.split("*").map(decodeModulePath) }
            : decodeModulePath(pathname),
        ];
      }
    }
  }
}
