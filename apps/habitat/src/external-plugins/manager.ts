import { readFile, rm } from "node:fs/promises";
import { basename, join, parse, resolve } from "node:path";
import type { Interfaces } from "@oclif/core";
import { Config, Errors, ux } from "@oclif/core";

import { BunPackageManager, type ExternalPluginLogLevel } from "./bun-runner.js";
import {
  isExactSemver,
  type ParsedPluginSpecifier,
  parsePluginInput,
  unsupportedSpecifierReason,
} from "./specifier.js";
import {
  applyTrustedDependenciesState,
  buildNormalizedPjson,
  captureDataDirSnapshot,
  type DataDirPackageJson,
  type DataDirSnapshot,
  dedupePluginRegistrations,
  fileExists,
  normalizePluginRegistrations,
  type PluginRegistration,
  readManifestObject,
  readTrustedDependenciesState,
  restoreDataDirSnapshot,
  type TrustedDependenciesState,
  writeManifestObject,
} from "./state.js";

function compareSemverPrecedence(left: string, right: string): number {
  const cleanLeft = left.replace(/\+.*/u, "");
  const cleanRight = right.replace(/\+.*/u, "");
  return Bun.semver.order(cleanLeft, cleanRight);
}

export function normaliseUpdateTag(
  jitPlugins: Readonly<Record<string, string>>,
  modifiedPlugins: PluginRegistration[],
  plugin: Extract<PluginRegistration, { type: "user" }>,
  currentDependencyRange?: string
): string {
  const effectiveTag = plugin.tag ?? currentDependencyRange ?? "latest";
  if (!isExactSemver(effectiveTag)) {
    return `${plugin.name}@${effectiveTag}`;
  }
  const jitVersion = jitPlugins[plugin.name];
  if (jitVersion !== undefined && isExactSemver(jitVersion)) {
    if (compareSemverPrecedence(effectiveTag, jitVersion) > 0) {
      return `${plugin.name}@${effectiveTag}`;
    }
    if (jitVersion !== effectiveTag) {
      modifiedPlugins.push({ ...plugin, tag: jitVersion });
    }
    return `${plugin.name}@${jitVersion}`;
  }
  return `${plugin.name}@${effectiveTag}`;
}

export function formatBlockedScriptsWarning(options: {
  readonly blockedPackages: readonly string[];
  readonly owningDir: string;
  readonly manifestLacksTrustedDependencies: boolean;
}): string {
  const packages = options.blockedPackages.join(" ");
  const lines = [
    `Lifecycle scripts were blocked by Bun in ${options.owningDir} for: ${options.blockedPackages.join(", ")}.`,
    `To explicitly trust them, run inside ${options.owningDir}: bun pm trust ${packages}`,
  ];
  if (options.manifestLacksTrustedDependencies) {
    lines.push(
      `Note: ${join(options.owningDir, "package.json")} currently has no "trustedDependencies" field. Running "bun pm trust" will create "trustedDependencies" and replace Bun's built-in default-trusted list, so previously default-trusted npm-registry packages may later require explicit approval.`
    );
  }
  return lines.join("\n");
}

export class ExternalPluginsManager {
  readonly config: Interfaces.Config;
  readonly bun: BunPackageManager;
  readonly logLevel: ExternalPluginLogLevel;

  constructor(options: {
    readonly config: Interfaces.Config;
    readonly logLevel?: ExternalPluginLogLevel;
  }) {
    this.config = options.config;
    this.logLevel = options.logLevel ?? "notice";
    this.bun = new BunPackageManager({
      config: this.config,
      logLevel: this.logLevel,
    });
  }

  get pjsonPath(): string {
    return join(this.config.dataDir, "package.json");
  }

  assertBunRuntime(): string {
    return this.bun.assertAvailable();
  }

  friendlyName(name: string): string {
    const { pluginPrefix, scope } = this.config.pjson.oclif;
    if (!scope) return name;
    const match = name.match(
      new RegExp(`^@${escapeRegExp(scope)}/${escapeRegExp(pluginPrefix ?? "plugin")}-(.+)$`, "u")
    );
    return match?.[1] ?? name;
  }

  unfriendlyName(name: string): string | undefined {
    if (name.includes("@")) return undefined;
    const { pluginPrefix, scope } = this.config.pjson.oclif;
    if (!scope) return undefined;
    return `@${scope}/${pluginPrefix ?? "plugin"}-${name}`;
  }

  async maybeUnfriendlyName(name: string): Promise<string> {
    const unfriendly = this.unfriendlyName(name);
    if (!unfriendly) return name;
    if (typeof process.versions.bun === "string" && (await this.registryHasPackage(unfriendly))) {
      return unfriendly;
    }
    return name;
  }

  async readRawPjson(): Promise<DataDirPackageJson | undefined> {
    return readManifestObject(this.pjsonPath);
  }

  async readTrustedState(): Promise<TrustedDependenciesState> {
    return readTrustedDependenciesState(await this.readRawPjson());
  }

  async pjson(): Promise<DataDirPackageJson> {
    return buildNormalizedPjson(this.config.name, await this.readRawPjson());
  }

  async list(): Promise<PluginRegistration[]> {
    const raw = await this.readRawPjson();
    return normalizePluginRegistrations(raw?.oclif?.plugins);
  }

  async hasPlugin(name: string): Promise<PluginRegistration | false> {
    const list = await this.list();
    const friendly = this.friendlyName(name);
    const unfriendly = this.unfriendlyName(name) ?? name;
    return (
      list.find((plugin) => this.friendlyName(plugin.name) === friendly) ??
      list.find((plugin) => (this.unfriendlyName(plugin.name) ?? plugin.name) === unfriendly) ??
      list.find((plugin) => plugin.name === name) ??
      list.find((plugin) => plugin.type === "link" && resolve(plugin.root) === resolve(name)) ??
      false
    );
  }

  async add(...plugins: PluginRegistration[]): Promise<void> {
    const existing = await this.readRawPjson();
    const next = buildNormalizedPjson(this.config.name, existing);
    const existingPlugins = (next.oclif?.plugins ?? []) as PluginRegistration[];
    const merged = dedupePluginRegistrations([...existingPlugins, ...plugins]);
    next.oclif = {
      schema: 1,
      ...next.oclif,
      plugins: merged,
    };
    await writeManifestObject(this.pjsonPath, next);
  }

  async removeRegistration(name: string): Promise<void> {
    const existing = await this.readRawPjson();
    const next = buildNormalizedPjson(this.config.name, existing);
    if (next.dependencies) {
      delete next.dependencies[name];
    }
    const existingPlugins = (next.oclif?.plugins as PluginRegistration[]) ?? [];
    next.oclif = {
      schema: 1,
      ...next.oclif,
      plugins: existingPlugins.filter((plugin) => plugin.name !== name),
    };
    await writeManifestObject(this.pjsonPath, next);
  }

  async ensurePjson(trustState?: TrustedDependenciesState): Promise<void> {
    if (await fileExists(this.pjsonPath)) return;
    const initial = buildNormalizedPjson(this.config.name, undefined);
    if (trustState !== undefined) {
      applyTrustedDependenciesState(initial, trustState);
    }
    await writeManifestObject(this.pjsonPath, initial);
  }

  async install(
    spec: ParsedPluginSpecifier,
    options: { readonly force?: boolean } = {}
  ): Promise<Config> {
    this.assertBunRuntime();
    const snapshot = await captureDataDirSnapshot(this.config.dataDir);
    const beforePjson = await this.readRawPjson();
    const beforeTrust = readTrustedDependenciesState(beforePjson);
    const beforeDeps = { ...(beforePjson?.dependencies ?? {}) };

    let newlyInstalledName: string | undefined;
    try {
      await this.ensurePjson(beforeTrust);

      let installedName: string;
      let registration: Extract<PluginRegistration, { type: "user" }>;

      if (spec.type === "npm") {
        const target = `${spec.name}@${spec.tag}`;
        await this.bun.add([target], {
          cwd: this.config.dataDir,
          force: options.force,
          noCache: options.force,
        });
        installedName = spec.name;
        if (!Object.hasOwn(beforeDeps, installedName)) {
          newlyInstalledName = installedName;
        }
        registration = {
          name: installedName,
          tag: spec.tag,
          type: "user",
        };
      } else {
        await this.bun.add([spec.bunSpecifier], {
          cwd: this.config.dataDir,
          force: options.force,
          noCache: options.force,
        });
        const afterPjson = await this.readRawPjson();
        installedName = await this.resolveInstalledPackageName(
          spec,
          beforeDeps,
          afterPjson?.dependencies ?? {}
        );
        if (!Object.hasOwn(beforeDeps, installedName)) {
          newlyInstalledName = installedName;
        }
        registration = {
          name: installedName,
          type: "user",
          url: spec.url,
        };
      }

      const pluginRoot = join(this.config.dataDir, "node_modules", installedName);
      const loaded = await Config.load({
        devPlugins: false,
        name: installedName,
        root: pluginRoot,
        userPlugins: false,
      });
      this.assertValidPlugin(loaded);

      // Persist registration while preserving exact trustedDependencies tri-state and normalizing strings.
      const currentAfter = await this.readRawPjson();
      const next = buildNormalizedPjson(this.config.name, currentAfter);
      applyTrustedDependenciesState(next, beforeTrust);
      const currentPlugins = (next.oclif?.plugins ?? []) as PluginRegistration[];
      next.oclif = {
        schema: 1,
        ...next.oclif,
        plugins: dedupePluginRegistrations([...currentPlugins, registration]),
      };
      await writeManifestObject(this.pjsonPath, next);

      await this.warnIfBlockedScripts(this.config.dataDir, beforeTrust);
      if (spec.type !== "npm") {
        await this.warnIfMissingDeclaredFiles(loaded, pluginRoot);
      }

      return loaded;
    } catch (error) {
      const restoreError = await this.restoreAfterMutationFailure(snapshot, newlyInstalledName);
      if (restoreError !== undefined) {
        const primaryMsg = error instanceof Error ? error.message : String(error);
        const restoreMsg =
          restoreError instanceof Error ? restoreError.message : String(restoreError);
        throw new Errors.CLIError(
          `${primaryMsg}\nAdditionally, restoring prior plugin state failed: ${restoreMsg}`
        );
      }
      if (String(error).includes("EACCES")) {
        throw new Errors.CLIError(error instanceof Error ? error.message : String(error), {
          suggestions: [
            `Plugin failed to install because of a permissions error.\nDoes your current user own the directory ${this.config.dataDir}?`,
          ],
        });
      }
      throw error;
    }
  }

  async link(targetPath: string, options: { readonly install: boolean }): Promise<Config> {
    const resolvedRoot = resolve(targetPath);
    const loaded = await Config.load(resolvedRoot);
    this.assertValidPlugin(loaded);

    if (options.install) {
      const hasBunLock =
        (await fileExists(join(loaded.root, "bun.lock"))) ||
        (await fileExists(join(loaded.root, "bun.lockb")));
      if (hasBunLock) {
        this.assertBunRuntime();
        const linkedManifest = await readManifestObject(join(loaded.root, "package.json"));
        const linkedTrust = readTrustedDependenciesState(linkedManifest);
        await this.bun.installFrozenNoSave({ cwd: loaded.root });
        await this.warnIfBlockedScripts(loaded.root, linkedTrust);
      } else {
        const foreignLock = await this.detectForeignLockfile(loaded.root);
        if (foreignLock !== undefined) {
          ux.warn(
            `${foreignLock} is not managed automatically by Bun during plugins:link. The link succeeded, but you may need to install dependencies manually in ${loaded.root}.`
          );
        } else {
          ux.warn(
            `No native Bun lockfile (bun.lock or bun.lockb) found in ${loaded.root}. The link succeeded, but you may need to install dependencies manually in ${loaded.root}.`
          );
        }
      }
    }

    await this.add({
      name: loaded.name,
      root: loaded.root,
      type: "link",
    });
    return loaded;
  }

  async uninstall(name: string): Promise<void> {
    const existing = await this.readRawPjson();
    const plugins = normalizePluginRegistrations(existing?.oclif?.plugins);
    const target = plugins.find((plugin) => plugin.name === name);
    const beforeTrust = readTrustedDependenciesState(existing);

    if (target?.type === "user") {
      this.assertBunRuntime();
      try {
        await this.bun.remove([name], { cwd: this.config.dataDir });
      } catch (error) {
        ux.warn(error instanceof Error ? error.message : String(error));
      }
    }

    const after = await this.readRawPjson();
    const next = buildNormalizedPjson(this.config.name, after ?? existing);
    applyTrustedDependenciesState(next, beforeTrust);
    if (next.dependencies) {
      delete next.dependencies[name];
    }
    next.oclif = {
      schema: 1,
      ...next.oclif,
      plugins: ((next.oclif?.plugins as PluginRegistration[]) ?? []).filter(
        (plugin) => plugin.name !== name
      ),
    };
    await writeManifestObject(this.pjsonPath, next);
  }

  async update(): Promise<void> {
    this.assertBunRuntime();
    const beforePjson = await this.readRawPjson();
    const beforeTrust = readTrustedDependenciesState(beforePjson);
    const snapshot = await captureDataDirSnapshot(this.config.dataDir);
    let userPlugins = normalizePluginRegistrations(beforePjson?.oclif?.plugins).filter(
      (plugin): plugin is Extract<PluginRegistration, { type: "user" }> => plugin.type === "user"
    );
    if (userPlugins.length === 0) return;

    try {
      // Migrate deprecated root aliases if declared.
      const aliases = this.config.pjson.oclif.aliases ?? {};
      for (const [aliasName, replacement] of Object.entries(aliases)) {
        const match = userPlugins.find((plugin) => plugin.name === aliasName);
        if (!match) continue;
        if (replacement) {
          const parsed = await parsePluginInput(replacement, {
            expandUnfriendly: (value) => this.maybeUnfriendlyName(value),
          });
          await this.install(parsed);
        }
        await this.uninstall(aliasName);
        userPlugins = userPlugins.filter((plugin) => plugin.name !== aliasName);
      }

      const urlPlugins = userPlugins.filter((plugin) => Boolean(plugin.url));
      if (urlPlugins.length > 0) {
        const specs: string[] = [];
        for (const plugin of urlPlugins) {
          const unsupported = unsupportedSpecifierReason(plugin.url!);
          if (unsupported !== undefined) {
            ux.warn(
              `Skipping update for ${plugin.name}: ${unsupported} Existing installation and registration were preserved.`
            );
            continue;
          }
          try {
            const parsed = await parsePluginInput(plugin.url!);
            specs.push(
              parsed.type === "npm" ? `${parsed.name}@${parsed.tag}` : parsed.bunSpecifier
            );
          } catch (error) {
            ux.warn(
              `Skipping update for ${plugin.name}: ${error instanceof Error ? error.message : String(error)} Existing installation and registration were preserved.`
            );
          }
        }
        if (specs.length > 0) {
          await this.bun.add(specs, {
            cwd: this.config.dataDir,
            force: true,
            noCache: true,
          });
        }
      }

      const npmPlugins = userPlugins.filter((plugin) => !plugin.url);
      const jitPlugins = this.config.pjson.oclif.jitPlugins ?? {};
      const modifiedPlugins: PluginRegistration[] = [];
      const currentDeps = (await this.readRawPjson())?.dependencies ?? {};
      if (npmPlugins.length > 0) {
        const targets = npmPlugins.map((plugin) =>
          normaliseUpdateTag(jitPlugins, modifiedPlugins, plugin, currentDeps[plugin.name])
        );
        await this.bun.add(targets, {
          cwd: this.config.dataDir,
          force: true,
          noCache: true,
        });
      }

      // Re-persist normalized registrations and exact trustedDependencies tri-state.
      const afterPjson = await this.readRawPjson();
      const next = buildNormalizedPjson(this.config.name, afterPjson);
      applyTrustedDependenciesState(next, beforeTrust);
      if (modifiedPlugins.length > 0) {
        const currentPlugins = (next.oclif?.plugins ?? []) as PluginRegistration[];
        next.oclif = {
          schema: 1,
          ...next.oclif,
          plugins: dedupePluginRegistrations([...currentPlugins, ...modifiedPlugins]),
        };
      }
      await writeManifestObject(this.pjsonPath, next);
      await this.warnIfBlockedScripts(this.config.dataDir, beforeTrust);
    } catch (error) {
      const restoreError = await this.restoreAfterMutationFailure(snapshot, undefined);
      if (restoreError !== undefined) {
        const primaryMsg = error instanceof Error ? error.message : String(error);
        const restoreMsg =
          restoreError instanceof Error ? restoreError.message : String(restoreError);
        throw new Errors.CLIError(
          `${primaryMsg}\nAdditionally, restoring prior plugin state failed: ${restoreMsg}`
        );
      }
      throw error;
    }
  }

  private async restoreAfterMutationFailure(
    snapshot: DataDirSnapshot,
    newlyInstalledName: string | undefined
  ): Promise<unknown> {
    try {
      await restoreDataDirSnapshot(snapshot);
      if (snapshot.pjsonBytes === null) {
        if (newlyInstalledName !== undefined) {
          await rm(join(this.config.dataDir, "node_modules", newlyInstalledName), {
            recursive: true,
            force: true,
          });
        }
        return undefined;
      }
      if (snapshot.bunLockBytes !== null || snapshot.bunLockbBytes !== null) {
        // Restore node_modules from the exact prior Bun lockfile (handles both distinct new
        // packages and same-name forced replacements of an already working extension).
        await this.bun.installOmitDev({
          cwd: this.config.dataDir,
          frozen: true,
          logLevel: "silent",
        });
        return undefined;
      }
      if (snapshot.packageLockBytes !== null) {
        // Npm-lock-only prior root: reinstall the prior graph via Bun's lockfile migration,
        // then restore original lockfile shape because Bun 1.3.14 writes bun.lock.
        await this.bun.installOmitDev({
          cwd: this.config.dataDir,
          logLevel: "silent",
        });
        await restoreDataDirSnapshot(snapshot);
        return undefined;
      }
      if (newlyInstalledName !== undefined) {
        await rm(join(this.config.dataDir, "node_modules", newlyInstalledName), {
          recursive: true,
          force: true,
        });
      }
      return undefined;
    } catch (restoreError) {
      return restoreError;
    }
  }

  assertValidPlugin(plugin: Config): true {
    if (plugin.valid) return true;
    const legacy = this.config.plugins.get("@oclif/plugin-legacy");
    const base = (plugin as unknown as { _base?: string })._base ?? "";
    if (legacy || base.includes("@oclif/plugin-legacy")) {
      return true;
    }
    throw new Errors.CLIError("plugin is invalid", {
      suggestions: [
        "Plugin failed to install because it does not appear to be a valid CLI plugin.\nIf you are sure it is, contact the CLI developer noting this error.",
      ],
    });
  }

  private async warnIfBlockedScripts(
    owningDir: string,
    trustState: TrustedDependenciesState
  ): Promise<void> {
    try {
      const blocked = await this.bun.listUntrusted(owningDir);
      if (blocked.length === 0) return;
      ux.warn(
        formatBlockedScriptsWarning({
          blockedPackages: blocked,
          owningDir,
          manifestLacksTrustedDependencies: trustState.kind === "absent",
        })
      );
    } catch {
      // Do not fail an already completed install if untrusted inspection is unavailable.
    }
  }

  private async warnIfMissingDeclaredFiles(plugin: Config, root: string): Promise<void> {
    const safeToNotExist = new Set(["npm-shrinkwrap.json", "oclif.lock", "oclif.manifest.json"]);
    const declaredFiles = Array.isArray(plugin.pjson.files)
      ? plugin.pjson.files.filter((entry: unknown): entry is string => typeof entry === "string")
      : [];
    const files = declaredFiles
      .map((file) => join(root, file))
      .filter((file) => !safeToNotExist.has(basename(file)));
    if (files.length === 0) return;
    const checks = await Promise.all(files.map((file) => fileExists(file)));
    if (!checks.every(Boolean)) {
      ux.warn(
        "This plugin may not work as expected because the prepare script did not produce all the expected files."
      );
    }
  }

  private async detectForeignLockfile(root: string): Promise<string | undefined> {
    for (const candidate of ["package-lock.json", "yarn.lock", "pnpm-lock.yaml"]) {
      if (await fileExists(join(root, candidate))) return candidate;
    }
    return undefined;
  }

  private async registryHasPackage(name: string): Promise<boolean> {
    try {
      await this.bun.info(name, { cwd: this.config.dataDir });
      return true;
    } catch {
      return false;
    }
  }

  private async resolveInstalledPackageName(
    spec: Extract<ParsedPluginSpecifier, { type: "file" | "repo" }>,
    beforeDeps: Readonly<Record<string, string>>,
    afterDeps: Readonly<Record<string, string>>
  ): Promise<string> {
    // 1. Prefer a newly added dependency key.
    const added = Object.keys(afterDeps).filter((key) => !Object.hasOwn(beforeDeps, key));
    if (added.length === 1 && added[0] !== undefined) return added[0];

    // 2. If reinstalling a local directory, read its package.json directly.
    if (spec.type === "file") {
      try {
        const localPkg = JSON.parse(
          await readFile(join(spec.localPath, "package.json"), "utf8")
        ) as { name?: unknown };
        if (typeof localPkg.name === "string" && Object.hasOwn(afterDeps, localPkg.name)) {
          return localPkg.name;
        }
      } catch {
        // Not a directory (e.g. a .tgz archive); fall through to value matching.
      }
    }

    // 3. Match by changed dependency value or matching base/URL.
    const changed = Object.keys(afterDeps).filter((key) => afterDeps[key] !== beforeDeps[key]);
    if (changed.length === 1 && changed[0] !== undefined) return changed[0];

    const targetBase = spec.type === "file" ? parse(spec.localPath).base : "";
    for (const [name, value] of Object.entries(afterDeps)) {
      if (value === spec.url || value === spec.bunSpecifier) return name;
      if (spec.type === "file" && targetBase.length > 0 && value.endsWith(targetBase)) {
        return name;
      }
      if (spec.type === "repo" && value.includes(spec.url.replace(/^git\+/u, ""))) {
        return name;
      }
    }

    throw new Errors.CLIError(`Could not determine installed plugin package name for ${spec.url}.`);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
