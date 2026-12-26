import type { SourceInventoryResult } from "@habitat-ai/resource-source-inventory";
import { Effect, type FileSystem, type Path } from "effect";
import type { CatalogIssue } from "../model/dto/catalog.js";
import { commandIssue, packageEntries } from "../model/policy/package-entries.js";
import { type Placement, sourceOwnerFailure } from "../model/policy/placement.js";
import { isSourceModule } from "../model/policy/repository-paths.js";

/** Entries and references share one inventory and the same nearest project decision. */
export const productionSourceIssues = Effect.fnUntraced(function* (
  projects: Placement,
  inventory: SourceInventoryResult,
  files: ReadonlySet<string>,
  root: string,
  fileSystem: FileSystem.FileSystem,
  path: Path.Path
) {
  const issues: CatalogIssue[] = [];
  const sources = new Set(inventory.paths);
  for (const path of inventory.trackedNonFilePaths) sources.delete(path);
  const canonical = Effect.fnUntraced(function* (relative: string) {
    if (!files.has(relative) || !sources.has(relative)) return false;
    const absolute = path.join(root, relative);
    const real = yield* Effect.result(fileSystem.realPath(absolute));
    return real._tag === "Success" && real.success === absolute;
  });

  // A directory import may use package.json even when that directory isn't a project.
  const metadata = new Map<string, string>();
  for (const name of sources) {
    if (name !== "package.json" && !name.endsWith("/package.json")) continue;
    if (!(yield* canonical(name))) continue;
    const contents = yield* Effect.result(fileSystem.readFileString(path.join(root, name)));
    if (contents._tag === "Success") metadata.set(name, contents.success);
  }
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
    const parsed = packageEntries(registration, contents, files, path);
    issues.push(...parsed.issues);
    for (const entry of parsed.entries) {
      const { name, target } = entry;
      if (entry.kind === "module" && !files.has(target)) {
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

  const origins = new Map<string, string>();
  for (const relative of sources) {
    if (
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
  if (origins.size) {
    const { sourceReferenceIssues } = yield* Effect.promise(
      () => import("../model/policy/source-references.js")
    );
    const directory = root.split(path.sep).join("/") + "/";
    for (const issue of sourceReferenceIssues(projects, files, origins, metadata, directory))
      issues.push(issue);
  }
  return issues;
});
