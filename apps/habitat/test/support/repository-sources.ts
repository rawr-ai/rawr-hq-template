import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/** Selecting a Grit subject does not assign it a repository role. */
export async function declareFixtureSources(
  root: string,
  directory: string,
  files: readonly string[],
  scripts: readonly string[] = [],
  selector = `${directory}/**`
) {
  const id = "fixture_sources";
  const packet = `.habitat/overlays/repository/rules/${id}`;
  await mkdir(path.join(root, packet), { recursive: true });
  const rule = {
    schemaVersion: 2,
    id,
    title: "Keep the exact test inputs and check scripts",
    placement: { niche: "repository", blueprint: "_self", category: "structure" },
    operation: { kind: "check" },
    ownerProject: "habitat",
    lane: "enforced",
    forbids: "unrelated source files",
    why: "Only the declared fixtures and check scripts belong in this test.",
    remediate: "Restore the declared inputs.",
    message: "Unexpected fixture input.",
    pathCoverage: [{ kind: "exact-path", patterns: [selector, ...scripts] }],
    supportFiles: { baseline: `${packet}/baseline.json` },
    runner: {
      name: "habitat",
      mode: "structure",
      files: { structure: `${packet}/structure.toml` },
    },
  };
  await writeFile(path.join(root, packet, "rule.json"), JSON.stringify(rule));
  await writeFile(path.join(root, packet, "baseline.json"), "[]");
  await writeFile(
    path.join(root, packet, "structure.toml"),
    `schemaVersion = 3

[[scopes]]
name = "subjects"
kind = "directory"
root = "${directory}"
mode = "closed"
sourceRole = "repository"
required = ${JSON.stringify(files)}
${scripts
  .map(
    (script, index) => `
[[scopes]]
name = "script-${index}"
kind = "file"
root = ${JSON.stringify(script)}
mode = "closed"
sourceRole = "repository"
`
  )
  .join("")}`
  );
}
