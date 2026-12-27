import type { SourceInventoryResult } from "@habitat-ai/resource-source-inventory";
import { Effect, type FileSystem, type Path, type PlatformError } from "effect";
import type { CatalogIssue, HabitatCatalog } from "../model/dto/catalog.js";
import {
  commandIssue,
  compiledEntryIssues,
  type Entry,
  type PackageBuild,
  packageEntries,
} from "../model/policy/package-entries.js";
import { projectPlacement, sourceOwnerFailure } from "../model/policy/placement.js";
import { privateSourceEvidence } from "../model/policy/private-sources.js";
import {
  isSourceModule,
  isVendorAddress,
  isVendorModule,
  workspaceCheckPath,
} from "../model/policy/repository-paths.js";
import type { PrivateScope } from "../model/policy/structure.js";

/** Entries and references share one inventory and the same nearest project decision. */
export const observeSourcePlacement = Effect.fnUntraced(function* ({
  catalog,
  repositorySources,
  privateScopes,
  workspaceCheckCaller,
  inventory,
  files,
  root,
  fileSystem,
  path,
}: {
  catalog: HabitatCatalog;
  repositorySources: ReadonlySet<string>;
  privateScopes: readonly PrivateScope[];
  workspaceCheckCaller: string | undefined;
  inventory: SourceInventoryResult;
  files: ReadonlySet<string>;
  root: string;
  fileSystem: FileSystem.FileSystem;
  path: Path.Path;
}) {
  const sources = new Set(inventory.paths);
  const trackedNonFilePaths = new Set(inventory.trackedNonFilePaths);
  for (const path of trackedNonFilePaths) sources.delete(path);
  const canonical = Effect.fnUntraced(function* (relative: string) {
    if (!files.has(relative) || !sources.has(relative)) return false;
    const absolute = path.join(root, relative);
    const real = yield* Effect.result(fileSystem.realPath(absolute));
    return real._tag === "Success" && real.success === absolute;
  });

  const read = Effect.fnUntraced(function* (relative: string) {
    if (!(yield* canonical(relative))) return;
    const result = yield* Effect.result(fileSystem.readFileString(path.join(root, relative)));
    if (result._tag === "Success") return result.success;
  });
  const issues: CatalogIssue[] = [];
  // Discovery supplies source and metadata. Only an addressed vendor name can
  // request an extra file observation, and its contents never enter either set.
  const vendorNames = inventory.paths.filter(isVendorModule);
  const probed = new Set<string>();
  const liveVendor = new Set<string>();
  const destinations = Effect.fnUntraced(function* <T>(
    resolve: (exists: (target: string, runtime?: boolean) => boolean) => T
  ) {
    const pending = new Set<string>();
    const exists = (target: string, runtime = false) => {
      if (files.has(target)) return true;
      // Extensionless files and JSON can shadow a module without supplying source.
      if (!runtime && !isSourceModule(target)) return false;
      if (liveVendor.has(target)) return true;
      if (!probed.has(target) && isVendorAddress(target)) pending.add(target);
      return false;
    };
    const result = resolve(exists);
    const count = liveVendor.size;
    for (const target of pending) {
      probed.add(target);
      if (path.isAbsolute(target) || target.includes("\0") || target.split(/[\\/]/u).includes(".."))
        continue;
      const stat = yield* Effect.result(fileSystem.stat(path.join(root, target)));
      if (stat._tag === "Success") {
        if (stat.success.type === "File") liveVendor.add(target);
      } else if (!missing(stat.failure)) {
        issues.push({
          code: "authority-filesystem-failed",
          path: target,
          message:
            "Cannot inspect this module destination. Restore access and rerun the full check.",
        });
      }
    }
    return liveVendor.size === count ? result : resolve(exists);
  });
  // A missing or linked member needs repair, not a second declaration.
  const declared = new Set(repositorySources);
  declared.delete(workspaceCheckPath);
  // Required membership must hold even on a cache hit for the structure rule.
  for (const file of repositorySources) {
    if (!(yield* canonical(file))) {
      issues.push({
        code: "authority-repository-source",
        path: file,
        message:
          "Restore this required repository source as a Git-visible file at its canonical path or update the structure.toml scope and review the change.",
      });
    }
  }
  const eslint = "eslint.config.mjs";
  if (files.has(workspaceCheckPath) || files.has(eslint)) {
    const nx = yield* read("nx.json");
    if (nx !== undefined) {
      const { presetInputs } = yield* Effect.promise(() => import("../model/policy/preset.js"));
      const inputs = presetInputs(nx, yield* read("scripts/habitat/project.json"));
      if (
        inputs?.check &&
        workspaceCheckCaller &&
        (yield* read(workspaceCheckPath)) === workspaceCheckCaller
      )
        declared.add(workspaceCheckPath);
      if (inputs?.eslint && (yield* canonical(eslint))) declared.add(eslint);
    }
  }

  // A directory import may use package.json even when that directory isn't a project.
  const metadata = new Map<string, string>();
  for (const name of sources) {
    if (name !== "package.json" && !name.endsWith("/package.json")) continue;
    const contents = yield* read(name);
    if (contents !== undefined) metadata.set(name, contents);
  }
  const origins = new Map<string, string>();
  for (const scope of privateScopes) {
    const project = scope.root + "/project.json";
    const contents = yield* read(project);
    if (contents !== undefined) metadata.set(project, contents);
    for (const member of scope.members) {
      const text = yield* read(member);
      if (text !== undefined) origins.set(member, text);
    }
  }
  const evidence = privateSourceEvidence(privateScopes, {
    metadata,
    files,
    sources,
    trackedNonFilePaths,
    origins,
  });
  const projects = projectPlacement(catalog, inventory, files, declared, evidence);
  issues.push(...evidence.issues, ...projects.issues);
  for (const member of origins.keys()) {
    if (!projects.privateOwners.has(member)) origins.delete(member);
  }
  const builds: PackageBuild[] = [];
  const registrations = new Map<string, Entry[]>();
  for (const registration of projects.manifests) {
    const manifest = registration.path;
    const contents = metadata.get(manifest);
    if (contents === undefined) {
      issues.push(
        commandIssue(
          manifest,
          "Restore a readable, Git-visible package.json at its canonical path to check package entries."
        )
      );
      continue;
    }
    const parsed = yield* destinations((exists) =>
      packageEntries(registration, contents, files, path, vendorNames, exists)
    );
    registrations.set(manifest, parsed.entries);
    issues.push(...parsed.issues);
    if (parsed.project && parsed.outputs.length) {
      const project = path.join(path.dirname(manifest), parsed.project).split(path.sep).join("/");
      const config = files.has(project)
        ? project
        : path.join(project, "tsconfig.json").split(path.sep).join("/");
      if (files.has(config)) builds.push({ manifest, config, outputs: parsed.outputs });
    }
  }

  for (const relative of sources) {
    if (
      origins.has(relative) ||
      !files.has(relative) ||
      !isSourceModule(relative) ||
      sourceOwnerFailure(relative, projects)
    ) {
      continue;
    }
    const absolute = path.join(root, relative);
    const real = yield* Effect.result(fileSystem.realPath(absolute));
    if (real._tag === "Success" && real.success !== absolute) continue;
    const contents =
      real._tag === "Success"
        ? yield* Effect.result(fileSystem.readFileString(absolute))
        : undefined;
    if (contents?._tag !== "Success") {
      issues.push({
        code: "authority-source-reference",
        path: relative,
        message:
          "Cannot read production source. Restore the file at its canonical path and rerun the full check.",
      });
      continue;
    }
    origins.set(relative, contents.success);
  }
  const projections = new Set<Entry>();
  if (origins.size || builds.length) {
    const directory = root.split(path.sep).join("/") + "/";
    const { localConfig, sourceConfigs, outputSources } = yield* Effect.promise(
      () => import("../model/policy/compiler-paths.js")
    );
    const configBySource = sourceConfigs(directory, files, origins.keys());
    const configTexts = new Map<string, string>();
    // Observe required lookup bases first. Unsupported builds cannot add lookup failures.
    const observed = new Set<string>();
    const buildConfigs = new Set(builds.map(({ config }) => directory + config));
    for (const pending of [new Set(configBySource.values()), buildConfigs]) {
      for (const config of pending) {
        if (observed.has(config)) continue;
        observed.add(config);
        const relative = config.slice(directory.length);
        const text = origins.get(relative) ?? metadata.get(relative) ?? (yield* read(relative));
        const input = text === undefined ? undefined : localConfig(directory, files, config, text);
        if (!input) {
          if (pending === buildConfigs) continue;
          issues.push({
            code: "authority-source-reference",
            path: relative,
            message:
              "Cannot check local compiler paths. Restore a readable, canonical Git-visible configuration and use arrays of strings for paths.",
          });
          continue;
        }
        configTexts.set(config, input.text);
        for (const base of input.bases) pending.add(base);
      }
    }
    for (const build of builds) {
      const addresses = outputSources(directory, configTexts, directory + build.config, files);
      if (!addresses) continue;
      for (const entry of registrations.get(build.manifest) ?? []) {
        const { name, target } = entry;
        if (!liveVendor.has(target) || !addresses.has(target)) continue;
        if (build.outputs.some((output) => output.name === name && output.matches(target))) {
          projections.add(entry);
        }
      }
      issues.push(...compiledEntryIssues(build, addresses, projects, origins));
    }
    const { sourceReferences } = yield* Effect.promise(
      () => import("../model/policy/source-references.js")
    );
    const references = sourceReferences(projects, {
      root: directory,
      origins,
      metadata,
      configBySource,
      configTexts,
    });
    const referenceIssues = yield* destinations(references);
    for (const issue of referenceIssues) issues.push(issue);
  }
  for (const [manifest, entries] of registrations) {
    for (const entry of entries) {
      const { name, target } = entry;
      if (entry.kind === "module" && projections.has(entry)) continue;
      if (entry.kind === "module" && !files.has(target) && !liveVendor.has(target)) {
        // A case variant or directory link can reach a file under an unlisted name.
        // A genuinely absent address may instead rely on extension substitution.
        const present = yield* Effect.result(fileSystem.exists(path.join(root, target)));
        if (present._tag === "Success" && !present.success) continue;
      }
      const reason =
        sourceOwnerFailure(target, projects, entry.kind) ??
        ((yield* canonical(target)) ? undefined : "the file is missing, ignored or aliased");
      if (!reason) continue;
      if (entry.kind === "command") {
        issues.push(
          commandIssue(
            manifest,
            `Command ${name} targets ${target} but ${reason}. Point it to a selected SDK app's bin/ or src/ launcher, or remove the registration.`
          )
        );
      } else {
        issues.push({
          code: "authority-package-entry",
          path: manifest,
          message: `${name} targets ${target} but ${reason}. Point it to a public module of a selected production project or remove the entry.`,
        });
      }
    }
  }
  return { issues, privateSources: evidence.candidates };
});

function missing(error: PlatformError.PlatformError) {
  if (error.reason._tag === "NotFound") return true;
  const cause = error.reason.cause;
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOTDIR";
}
