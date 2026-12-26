import type { SourceInventoryResult } from "@habitat-ai/resource-source-inventory";
import { Effect, type FileSystem, type Path } from "effect";
import type { CatalogIssue } from "../model/dto/catalog.js";
import {
  commandIssue,
  entryOwnerFailure,
  type Placement,
  packageEntries,
} from "../model/policy/package-entries.js";

/** Discovery saw live files, including file links. Only canonical sources can supply entries. */
export const packageIssues = Effect.fnUntraced(function* (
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

  for (const registration of projects.manifests) {
    const manifest = registration.path;
    const contents = (yield* canonical(manifest))
      ? yield* Effect.result(fileSystem.readFileString(path.join(root, manifest)))
      : undefined;
    if (contents?._tag !== "Success") {
      issues.push(
        commandIssue(
          manifest,
          "Restore a readable, Git-visible package.json at its canonical path to check package entries."
        )
      );
      continue;
    }
    const parsed = packageEntries(registration, contents.success, files, path);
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
        entryOwnerFailure(entry, projects) ??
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
  return issues;
});
