import type { SourceInventoryResult } from "@habitat-ai/resource-source-inventory";
import { Effect, type FileSystem, type Path } from "effect";
import type { CatalogIssue } from "../model/dto/catalog.js";
import {
  commandIssue,
  commandOwnerFailure,
  type Placement,
  packageCommands,
} from "../model/policy/package-commands.js";

/** Discovery saw live files, including file links. Only canonical sources can supply commands. */
export const commandIssues = Effect.fnUntraced(function* (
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

  for (const manifest of projects.manifests) {
    const contents = (yield* canonical(manifest))
      ? yield* Effect.result(fileSystem.readFileString(path.join(root, manifest)))
      : undefined;
    if (contents?._tag !== "Success") {
      issues.push(
        commandIssue(
          manifest,
          "Restore a readable, Git-visible package.json at its canonical path to check installed commands."
        )
      );
      continue;
    }
    const parsed = packageCommands(manifest, contents.success, files);
    issues.push(...parsed.issues);
    for (const { name, target } of parsed.commands) {
      const reason =
        commandOwnerFailure(target, projects) ??
        ((yield* canonical(target)) ? undefined : "the file is missing, ignored or aliased");
      if (reason) {
        issues.push(
          commandIssue(
            manifest,
            `Command ${name} targets ${target} but ${reason}. Point it to a selected SDK app's bin/ or src/ launcher, or remove the registration.`
          )
        );
      }
    }
  }
  return issues;
});
