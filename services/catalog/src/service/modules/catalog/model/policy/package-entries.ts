import type { Path } from "effect";
import type { CatalogIssue } from "../dto/catalog.js";
import { bunRelativeSource, bunSource, decodeModulePath, exportPattern } from "./module-address.js";
import { type Placement, sourceOwnerFailure } from "./placement.js";
import { excludedTarget, isSourceModule, isVendorModule } from "./repository-paths.js";

export type Entry = {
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

export type PackageBuild = {
  readonly manifest: string;
  readonly config: string;
  readonly outputs: readonly { name: string; matches: (output: string) => boolean }[];
};

export function compiledEntryIssues(
  { manifest, config, outputs }: PackageBuild,
  addresses: ReadonlyMap<string, readonly string[]>,
  projects: Placement,
  origins: ReadonlyMap<string, string>
) {
  const issues: CatalogIssue[] = [];
  for (const [output, sources] of addresses) {
    const declarations = outputs.filter(({ matches }) => matches(output));
    if (!declarations.length) continue;
    // A collision can obscure the producer while leaving ownership conclusive.
    const denied: string[] = [];
    for (const source of sources) {
      const reason =
        sourceOwnerFailure(source, projects) ??
        (origins.has(source) ? undefined : "the source is ignored, unreadable or aliased");
      if (reason) denied.push(`${source} (${reason})`);
    }
    if (denied.length !== sources.length) continue;
    for (const { name } of declarations) {
      issues.push({
        code: "authority-package-entry",
        path: manifest,
        message: `${name} targets ${output}. Under ${config}, this entry can only come from ${denied.join(" or ")}. Point it to a public module of a selected production project or remove the entry.`,
      });
    }
  }
  return issues;
}

function buildProject(pkg: object) {
  if (!("scripts" in pkg) || !pkg.scripts || typeof pkg.scripts !== "object") return;
  if (!("build" in pkg.scripts) || typeof pkg.scripts.build !== "string") return;
  const script = pkg.scripts.build.trim();
  // Generated builds clear dist before tsc. Other shell prefixes can change what tsc builds.
  const command = script.replace(
    /^(?:rm[ \t]+-rf[ \t]+dist|bun[ \t]+--eval[ \t]+'[^'\r\n]*')[ \t]*&&[ \t]*/u,
    ""
  );
  const match = /^tsc(?:\s+(?:-p\s+|--project(?:\s+|=))([\w./-]+))?$/u.exec(command);
  if (match && !match[1]?.startsWith("/")) return match[1] ?? "tsconfig.json";
}

/** One package read supplies installed commands and declared import destinations. */
export function packageEntries(
  { path: manifest, checkEntries }: Placement["manifests"][number],
  contents: string,
  files: ReadonlySet<string>,
  path: Path.Path,
  vendorNames: readonly string[],
  exists: (target: string) => boolean
) {
  const entries: Entry[] = [];
  const issues: CatalogIssue[] = [];
  const outputs: { name: string; matches: (output: string) => boolean }[] = [];
  const report = (message: string) => issues.push(commandIssue(manifest, message));
  let pkg: unknown;
  try {
    pkg = JSON.parse(contents);
  } catch {
    report("Cannot read package entries. Restore a valid JSON package manifest.");
    return { entries, issues, outputs, project: undefined };
  }
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
    report("Cannot read package entries. Restore a package manifest object.");
    return { entries, issues, outputs, project: undefined };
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
  const project = checkEntries ? buildProject(pkg) : undefined;
  if (checkEntries) {
    for (const [name, source] of declaredModules(pkg)) {
      if (typeof source !== "string") {
        const [first, ...rest] = source.parts;
        const matches = exportPattern([base + first.slice(2), ...rest], exists, source.key);
        if (project) outputs.push({ name, matches });
        for (const target of files) {
          if (isSourceModule(target) && matches(target) && !excludedTarget(target)) {
            entries.push({ kind: "module", name, target });
          }
        }
        for (const target of vendorNames) {
          if (matches(target) && exists(target)) entries.push({ kind: "module", name, target });
        }
        continue;
      }
      const module = isSourceModule(source);
      if (!module && name !== "main" && name !== "module") continue;
      const target = path.join(base, source).split(path.sep).join("/");
      if (path.isAbsolute(source) || target.startsWith("../") || source.includes("\0")) {
        issues.push({
          code: "authority-package-entry",
          path: manifest,
          message: `${name} targets ${source}. Use a relative entry inside the workspace owned by a production project.`,
        });
        continue;
      }
      if (!module) {
        // A native package entry may address a directory. Exports require an exact file.
        const kinds = name === "main" ? (["main"] as const) : (["import", "require"] as const);
        const resolved = new Set(kinds.map((kind) => bunRelativeSource(target, exists, kind)));
        for (const file of resolved) {
          if (file && isSourceModule(file) && (!excludedTarget(file) || isVendorModule(file)))
            entries.push({ kind: "module", name, target: file });
        }
        continue;
      }
      if (project) outputs.push({ name, matches: (output) => output === target });
      // Warm build directories cannot supply evidence of their own source.
      if (isVendorModule(target)) {
        if (exists(target)) entries.push({ kind: "module", name, target });
      } else if (!excludedTarget(target)) {
        entries.push({ kind: "module", name, target });
      } else {
        continue;
      }
      const implementation = bunSource(target, exists);
      if (implementation) entries.push({ kind: "module", name, target: implementation });
    }
  }
  return { entries, issues, outputs, project };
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
