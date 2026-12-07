import { access, cp, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Errors, ux } from "@oclif/core";

export type PluginRegistration =
  | {
      readonly name: string;
      readonly type: "user";
      readonly tag?: string;
      readonly url?: string;
    }
  | {
      readonly name: string;
      readonly type: "link";
      readonly root: string;
    };

export type TrustedDependenciesState =
  | { readonly kind: "absent" }
  | { readonly kind: "present"; readonly values: readonly string[] };

export interface DataDirPackageJson extends Record<string, unknown> {
  name?: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  trustedDependencies?: string[];
  oclif?: {
    schema?: number;
    plugins?: (string | PluginRegistration)[];
    [key: string]: unknown;
  };
}

export interface DataDirSnapshot {
  readonly dataDir: string;
  readonly pjsonPath: string;
  readonly pjsonBytes: Buffer | null;
  readonly bunLockPath: string;
  readonly bunLockBytes: Buffer | null;
  readonly bunLockbPath: string;
  readonly bunLockbBytes: Buffer | null;
  readonly packageLockPath: string;
  readonly packageLockBytes: Buffer | null;
  readonly hadNodeModulesBefore: boolean;
  readonly nodeModulesBackup: string | null;
}

const DATA_DIR_LOCK_FILENAME = ".habitat-plugins.lock";
const LOCK_RETRY_MS = 25;
const LOCK_TIMEOUT_MS = 60_000;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Serialize mutating lifecycle operations across processes for one Oclif dataDir. */
export async function withDataDirLock<T>(dataDir: string, operation: () => Promise<T>): Promise<T> {
  await mkdir(dataDir, { recursive: true });
  const lockPath = join(dataDir, DATA_DIR_LOCK_FILENAME);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;

  let acquired = false;
  let notifiedContention = false;
  while (!acquired) {
    try {
      const handle = await open(lockPath, "wx");
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now() }), "utf8");
        await handle.close();
      } catch (initError) {
        await handle.close().catch(() => {});
        await rm(lockPath, { force: true }).catch(() => {});
        throw initError;
      }
      acquired = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      // Detect abandoned locks without an unsafe automatic unlink race across contenders.
      let ownerPid: number | undefined;
      try {
        const raw = await readFile(lockPath, "utf8");
        const parsed = JSON.parse(raw) as { pid?: unknown };
        if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid)) {
          ownerPid = parsed.pid;
        }
      } catch {
        // Lock file may still be initializing or already removed; retry.
      }
      if (ownerPid !== undefined && !isProcessAlive(ownerPid)) {
        throw new Errors.CLIError(
          `Found an abandoned habitat plugins lock at ${lockPath} (PID ${ownerPid} is no longer running). Confirm no plugins operation is active and remove ${lockPath} before retrying.`
        );
      }
      if (!notifiedContention && ownerPid !== undefined) {
        notifiedContention = true;
        ux.stderr(
          `Waiting for another habitat plugins operation (PID ${ownerPid}) holding ${lockPath}...`
        );
      }
      if (Date.now() >= deadline) {
        const holder = ownerPid !== undefined ? ` (PID ${ownerPid})` : "";
        throw new Errors.CLIError(
          `Timed out waiting for another habitat plugins operation${holder} holding ${lockPath} to finish.`
        );
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, LOCK_RETRY_MS));
    }
  }

  try {
    return await operation();
  } finally {
    await rm(lockPath, { force: true }).catch(() => {});
  }
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function dedupePluginRegistrations(
  plugins: readonly PluginRegistration[]
): PluginRegistration[] {
  const result: PluginRegistration[] = [];
  for (const candidate of plugins) {
    const existingIndex = result.findIndex(
      (entry) =>
        entry.name === candidate.name ||
        (entry.type === "link" &&
          candidate.type === "link" &&
          resolve(entry.root) === resolve(candidate.root))
    );
    if (existingIndex >= 0) {
      result[existingIndex] = candidate;
    } else {
      result.push(candidate);
    }
  }
  return result;
}

export function normalizePluginRegistrations(
  input: readonly (string | PluginRegistration)[] | undefined
): PluginRegistration[] {
  const normalized: PluginRegistration[] = [];
  for (const entry of input ?? []) {
    if (typeof entry === "string") {
      normalized.push({ name: entry, tag: "latest", type: "user" });
    } else if (typeof entry === "object" && entry !== null && typeof entry.name === "string") {
      normalized.push(entry);
    }
  }
  return dedupePluginRegistrations(normalized);
}

export function readTrustedDependenciesState(
  pjson: Readonly<Record<string, unknown>> | undefined
): TrustedDependenciesState {
  if (pjson === undefined || !Object.hasOwn(pjson, "trustedDependencies")) {
    return { kind: "absent" };
  }
  const value = pjson.trustedDependencies;
  if (!Array.isArray(value)) {
    return { kind: "absent" };
  }
  return {
    kind: "present",
    values: value.filter((item): item is string => typeof item === "string"),
  };
}

export function applyTrustedDependenciesState(
  pjson: Record<string, unknown>,
  state: TrustedDependenciesState
): void {
  if (state.kind === "absent") {
    delete pjson.trustedDependencies;
  } else {
    pjson.trustedDependencies = [...state.values];
  }
}

export async function readManifestObject(
  manifestPath: string
): Promise<DataDirPackageJson | undefined> {
  try {
    const raw = await readFile(manifestPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    return parsed as DataDirPackageJson;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    process.emitWarning(error as Error);
    return undefined;
  }
}

export function buildNormalizedPjson(
  cliName: string,
  existing: DataDirPackageJson | undefined
): DataDirPackageJson {
  const trustState = readTrustedDependenciesState(existing);
  const plugins = normalizePluginRegistrations(existing?.oclif?.plugins);
  const merged: DataDirPackageJson = {
    name: existing?.name ?? cliName,
    private: true,
    dependencies: {},
    ...existing,
    oclif: {
      schema: 1,
      ...existing?.oclif,
      plugins,
    },
  };
  applyTrustedDependenciesState(merged, trustState);
  return merged;
}

export async function writeManifestObject(
  manifestPath: string,
  pjson: DataDirPackageJson
): Promise<void> {
  await mkdir(dirname(manifestPath), { recursive: true });
  await writeFile(manifestPath, `${JSON.stringify(pjson, null, 2)}\n`, "utf8");
}

/** Atomically replace a manifest file via sibling temp file + rename so write failure keeps the prior file intact. */
export async function replaceManifestObjectAtomically(
  manifestPath: string,
  pjson: DataDirPackageJson
): Promise<void> {
  await mkdir(dirname(manifestPath), { recursive: true });
  const tempPath = join(dirname(manifestPath), `.package.json.tmp-${process.pid}-${Date.now()}`);
  try {
    await writeFile(tempPath, `${JSON.stringify(pjson, null, 2)}\n`, "utf8");
    await rename(tempPath, manifestPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function readBytesOrNull(filePath: string): Promise<Buffer | null> {
  try {
    return await readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function captureDataDirSnapshot(dataDir: string): Promise<DataDirSnapshot> {
  const pjsonPath = join(dataDir, "package.json");
  const bunLockPath = join(dataDir, "bun.lock");
  const bunLockbPath = join(dataDir, "bun.lockb");
  const packageLockPath = join(dataDir, "package-lock.json");
  const nodeModulesPath = join(dataDir, "node_modules");

  const [pjsonBytes, bunLockBytes, bunLockbBytes, packageLockBytes, hadNodeModulesBefore] =
    await Promise.all([
      readBytesOrNull(pjsonPath),
      readBytesOrNull(bunLockPath),
      readBytesOrNull(bunLockbPath),
      readBytesOrNull(packageLockPath),
      fileExists(nodeModulesPath),
    ]);

  // Preserve the exact prior node_modules tree before mutating so invalid-install rollback
  // restores preexisting installed files, symlinks, and trusted postinstall outputs unchanged
  // across Bun-lock, npm-lock, and lockless roots.
  let nodeModulesBackup: string | null = null;
  if (hadNodeModulesBefore) {
    nodeModulesBackup = join(dataDir, `.habitat-node-modules-backup-${process.pid}-${Date.now()}`);
    await cp(nodeModulesPath, nodeModulesBackup, {
      preserveTimestamps: true,
      recursive: true,
      verbatimSymlinks: true,
    });
  }

  return {
    dataDir,
    pjsonPath,
    pjsonBytes,
    bunLockPath,
    bunLockBytes,
    bunLockbPath,
    bunLockbBytes,
    packageLockPath,
    packageLockBytes,
    hadNodeModulesBefore,
    nodeModulesBackup,
  };
}

export async function cleanupDataDirSnapshot(snapshot: DataDirSnapshot): Promise<void> {
  if (snapshot.nodeModulesBackup !== null) {
    await rm(snapshot.nodeModulesBackup, { recursive: true, force: true });
  }
}

export async function restoreNodeModulesBackup(snapshot: DataDirSnapshot): Promise<void> {
  if (snapshot.nodeModulesBackup === null) return;
  const nodeModulesPath = join(snapshot.dataDir, "node_modules");
  const displacedPath = join(
    snapshot.dataDir,
    `.habitat-nm-displaced-${process.pid}-${Date.now()}`
  );
  let displaced = false;
  if (await fileExists(nodeModulesPath)) {
    await rename(nodeModulesPath, displacedPath);
    displaced = true;
  }
  try {
    await rename(snapshot.nodeModulesBackup, nodeModulesPath);
    if (displaced) {
      await rm(displacedPath, { recursive: true, force: true });
    }
  } catch (error) {
    if (displaced && !(await fileExists(nodeModulesPath))) {
      await rename(displacedPath, nodeModulesPath).catch(() => {});
    }
    throw error;
  }
}

export async function restoreDataDirSnapshot(snapshot: DataDirSnapshot): Promise<void> {
  const pairs: readonly [string, Buffer | null][] = [
    [snapshot.pjsonPath, snapshot.pjsonBytes],
    [snapshot.bunLockPath, snapshot.bunLockBytes],
    [snapshot.bunLockbPath, snapshot.bunLockbBytes],
    [snapshot.packageLockPath, snapshot.packageLockBytes],
  ];
  for (const [filePath, bytes] of pairs) {
    if (bytes === null) {
      await rm(filePath, { force: true });
    } else {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, bytes);
    }
  }
}
