import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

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
  readonly pjsonPath: string;
  readonly pjsonBytes: Buffer | null;
  readonly bunLockPath: string;
  readonly bunLockBytes: Buffer | null;
  readonly bunLockbPath: string;
  readonly bunLockbBytes: Buffer | null;
  readonly packageLockPath: string;
  readonly packageLockBytes: Buffer | null;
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
  return {
    pjsonPath,
    pjsonBytes: await readBytesOrNull(pjsonPath),
    bunLockPath,
    bunLockBytes: await readBytesOrNull(bunLockPath),
    bunLockbPath,
    bunLockbBytes: await readBytesOrNull(bunLockbPath),
    packageLockPath,
    packageLockBytes: await readBytesOrNull(packageLockPath),
  };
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
