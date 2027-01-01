import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { type NxJsonConfiguration, readJsonFile, type TargetConfiguration } from "@nx/devkit";
import type { BunLockFile } from "bun";
import semver from "semver";
import { parse } from "smol-toml";
import { ignoredInclusiveFilesets, literalPath } from "./input-paths.js";

const json = "{workspaceRoot}/bun.lock";
const raw = { fileset: json };
type Inputs = NonNullable<TargetConfiguration["inputs"]>;

// A local package can change without changing bun.lock. A raw lock alone cannot
// cover that case. Only project a lock whose registry packages cannot reach workspaces.
function registryIsSeparate(lock: BunLockFile): boolean {
  if (
    !lock.workspaces[""] ||
    lock.packages["@habitat-ai/cli"]?.length !== 4 ||
    lock.packages.nx?.length !== 4
  )
    return false;
  if (Object.values(lock.overrides ?? {}).some((spec) => !semver.validRange(spec))) return false;
  const names = new Set(Object.values(lock.workspaces).map((row) => row.name));
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!Array.isArray(entry)) return false;
    if (entry.length === 1) {
      const path = entry[0].slice(key.length + "@workspace:".length);
      if (entry[0] !== `${key}@workspace:${path}` || lock.workspaces[path]?.name !== key)
        return false;
      continue;
    }
    if (entry.length !== 4 || !entry[3]) return false;
    const info = entry[2];
    for (const deps of [
      info.dependencies,
      info.optionalDependencies,
      info.peerDependencies,
      info.devDependencies,
    ]) {
      for (const [name, spec] of Object.entries(deps ?? {})) {
        if (!names.has(name)) continue;
        // A workspace can share the name of a nested, exactly pinned registry package.
        const nested = lock.packages[`${key}/${name}`];
        if (nested?.length !== 4 || nested[0] !== `${name}@${spec}`) return false;
      }
    }
  }
  return true;
}

// A filtered JSON change alone may disappear from affected. Only default npm
// selection independently reaches every policy task on a lockfile change.
function canProject(root: string, nx: NxJsonConfiguration) {
  const js = nx.pluginsConfig?.["@nx/js"];
  if (js?.analyzeLockfile === false || (js?.projectsAffectedByDependencyUpdates ?? "all") !== "all")
    return false;
  const config = join(root, "bunfig.toml");
  if (!existsSync(config)) return false;
  const { install } = parse(readFileSync(config, "utf8"));
  return (
    typeof install === "object" && install && "linker" in install && install.linker === "isolated"
  );
}

// The graph keeps every representable path, including deleted patches. Only
// regular files inside the workspace can contribute a reusable observation.
function patchFiles(root: string, lock: BunLockFile) {
  const patches = new Set<string>();
  const files = [...new Set(Object.values(lock.patchedDependencies ?? {}))].sort();
  let covered = true;
  for (const path of files) {
    try {
      patches.add(literalPath(path));
      const file = join(root, path);
      if (
        path.includes("\\") ||
        path.split("/").includes("..") ||
        !statSync(file).isFile() ||
        realpathSync(file) !== join(realpathSync(root), path)
      )
        covered = false;
    } catch {
      covered = false;
    }
  }
  return { patches, files, covered };
}

// The daemon can hash before its watcher sees an in-place patch edit. Read
// the bytes once per policy invocation and keep the filesets for affected.
export function patchObservation(root: string): string | undefined {
  const lock = readJsonFile<BunLockFile>(join(root, "bun.lock"));
  const { files, covered } = patchFiles(root, lock);
  if (!covered) return;
  if (!files.length) return "ready";
  const hash = createHash("sha256");
  for (const path of files) {
    const bytes = readFileSync(join(root, path));
    hash.update(JSON.stringify([path, bytes.length])).update(bytes);
  }
  return hash.digest("hex");
}

export function lockInputs(root: string, nx: NxJsonConfiguration) {
  const inputs: Inputs = [raw];
  try {
    const lock = readJsonFile<BunLockFile>(join(root, "bun.lock"));
    const { patches, covered } = patchFiles(root, lock);
    inputs.push(...ignoredInclusiveFilesets(patches));
    if (!covered || !registryIsSeparate(lock)) return { inputs, cache: false };
    const project =
      (lock.lockfileVersion === 1 || lock.lockfileVersion === 2) && canProject(root, nx);
    // The root importer records unresolved optional dependencies independently of package.json.
    if (project)
      inputs.splice(
        0,
        1,
        { json, excludeFields: ["workspaces"] },
        { json, fields: ["workspaces."] }
      );
    return { inputs, cache: true };
  } catch {
    return { inputs, cache: false };
  }
}
