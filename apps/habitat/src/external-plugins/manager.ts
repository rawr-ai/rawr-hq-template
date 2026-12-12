import { readFile, rm, stat } from "node:fs/promises";
import { basename, join, parse, resolve } from "node:path";
import type { Interfaces } from "@oclif/core";
import { Config, Errors, Plugin, ux } from "@oclif/core";

import { BunPackageManager, type ExternalPluginLogLevel } from "./bun-runner.js";
import {
  invalidBunAddSpecifierReason,
  invalidGitRefReason,
  invalidSavedPackageNameReason,
  isExactSemver,
  type ParsedPluginSpecifier,
  parsePluginInput,
  unsupportedGitScheme,
  unsupportedSavedTagReason,
} from "./specifier.js";
import {
  applyTrustedDependenciesState,
  buildNormalizedPjson,
  captureDataDirSnapshot,
  cleanupDataDirSnapshot,
  type DataDirPackageJson,
  type DataDirSnapshot,
  dedupePluginRegistrations,
  fileExists,
  normalizePluginRegistrations,
  type PluginRegistration,
  readManifestObject,
  readTrustedDependenciesState,
  replaceManifestObjectAtomically,
  restoreDataDirSnapshot,
  restoreNodeModulesBackup,
  type TrustedDependenciesState,
  withDataDirLock,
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

export function hasNonEmptyUrl(
  plugin: Extract<PluginRegistration, { type: "user" }>
): plugin is Extract<PluginRegistration, { type: "user" }> & { readonly url: string } {
  return typeof plugin.url === "string" && plugin.url.length > 0;
}

/**
 * Shared manifest-dependency preflight for `plugins:update`, `UPDATE_HOOK`, and
 * `plugins:reset [--hard] --reinstall`. Names the blocking dependency classes without echoing
 * raw Git sources and selects a remediation command.
 */
export async function preflightBlockingManifestDependencies(options: {
  readonly bin: string;
  readonly dataDir: string;
  readonly pjsonPath: string;
  readonly dependencies: Readonly<Record<string, string>> | undefined;
  readonly userPlugins: readonly Extract<PluginRegistration, { type: "user" }>[];
}): Promise<{ readonly message: string; readonly suggestions: readonly string[] } | undefined> {
  const registeredUsers = new Map(options.userPlugins.map((entry) => [entry.name, entry]));
  const blockingDeps = await findUnsupportedManifestDependencies(
    options.dependencies,
    registeredUsers,
    options.dataDir
  );
  if (blockingDeps.length === 0) return undefined;
  const summary = blockingDeps.map(({ name, source }) => `${name} (${source})`).join(", ");
  const allNames = blockingDeps.map(({ name }) => name).join(" ");
  const registeredBlockers = blockingDeps
    .map(({ name }) => name)
    .filter((name) => registeredUsers.has(name));
  const suggestions: string[] = [];
  if (blockingDeps.length === 1 && registeredBlockers.length === 1) {
    const onlyName = registeredBlockers[0]!;
    suggestions.push(
      `Run "${options.bin} plugins uninstall ${onlyName}", then reinstall it from a supported source (npm registry, git+https://, git+http://, git+ssh://, ssh://, github:, gitlab:, bitbucket:, an HTTP(S) tarball URL, or an explicit local path).`
    );
  } else if (registeredBlockers.length === 0) {
    suggestions.push(
      `Run "bun remove -- ${allNames}" inside ${options.dataDir} to remove all blocking manifest dependencies, then retry.`
    );
  } else {
    const uninstallSequence = registeredBlockers
      .map((name) => `"${options.bin} plugins uninstall ${name}"`)
      .join(", then ");
    const regNoun =
      registeredBlockers.length === 1
        ? "its stale plugin registration"
        : "their stale plugin registrations";
    suggestions.push(
      `Run "bun remove -- ${allNames}" inside ${options.dataDir} to remove all blocking manifest dependencies, then run ${uninstallSequence} to remove ${regNoun}, and retry.`
    );
  }
  const message = `Cannot update or reinstall plugins because ${options.pjsonPath} contains Bun 1.3.14 dependency blockers: ${summary}. Existing installations and registrations were preserved untouched.`;
  return { message, suggestions };
}

export function formatBlockedScriptsWarning(options: {
  readonly blockedPackages: readonly string[];
  readonly owningDir: string;
  readonly manifestLacksTrustedDependencies: boolean;
}): string {
  const packages = options.blockedPackages.join(" ");
  const lines = [
    `Lifecycle scripts were blocked by Bun in ${options.owningDir} for: ${options.blockedPackages.join(", ")}.`,
    `To explicitly trust them, run in ${options.owningDir}:`,
    `  bun pm trust ${packages}`,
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
    if (name.trim().startsWith("-")) return name;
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

  /** Atomically replace dataDir/package.json with a clean seed retaining exact trustedDependencies tri-state. */
  async resetManifestAtomically(trustState: TrustedDependenciesState): Promise<void> {
    const seed = buildNormalizedPjson(this.config.name, undefined);
    applyTrustedDependenciesState(seed, trustState);
    await replaceManifestObjectAtomically(this.pjsonPath, seed);
  }

  async install(
    spec: ParsedPluginSpecifier,
    options: {
      readonly force?: boolean;
      readonly lockHeld?: boolean;
      readonly savedUrlRegistration?: {
        readonly url: string;
        readonly tag?: string;
      };
    } = {}
  ): Promise<Config> {
    this.assertBunRuntime();
    const runInstall = async (): Promise<Config> => {
      const snapshot = await captureDataDirSnapshot(this.config.dataDir);
      const beforePjson = await this.readRawPjson();
      const beforeTrust = readTrustedDependenciesState(beforePjson);
      const beforeDeps = { ...(beforePjson?.dependencies ?? {}) };

      let loaded: Config;
      let pluginRoot: string;
      try {
        await this.ensurePjson(beforeTrust);

        let installedName: string;

        if (spec.type === "npm") {
          const target = `${spec.name}@${spec.tag}`;
          await this.bun.add([target], {
            cwd: this.config.dataDir,
            force: options.force,
            noCache: options.force,
          });
          installedName = spec.name;
        } else {
          let bunAddTarget = spec.bunSpecifier;
          if (spec.type === "file") {
            const localName = await readLocalPackageName(spec.localPath);
            if (localName !== undefined) {
              const badLocalName = invalidSavedPackageNameReason(localName, "url");
              if (badLocalName !== undefined) {
                throw new Errors.CLIError(`Cannot install plugin "${localName}": ${badLocalName}`);
              }
              if (Object.hasOwn(beforeDeps, localName)) {
                const qualifiedTarget = `${localName}@file:${spec.localPath}`;
                if (invalidBunAddSpecifierReason(qualifiedTarget) === undefined) {
                  // Explicitly qualify same-name local replacements to avoid Bun 1.3.14 DependencyLoop
                  // (including legacy uppercase names when the path carries no unsafe ref fragment).
                  bunAddTarget = qualifiedTarget;
                }
              }
            }
          }
          await this.bun.add([bunAddTarget], {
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
        }

        const registrationSource: "url" | "tag" =
          options.savedUrlRegistration !== undefined || spec.type !== "npm" ? "url" : "tag";
        const badInstalledName = invalidSavedPackageNameReason(installedName, registrationSource);
        if (badInstalledName !== undefined) {
          throw new Errors.CLIError(
            `Cannot install plugin "${installedName}": ${badInstalledName}`
          );
        }

        const registration: Extract<PluginRegistration, { type: "user" }> =
          options.savedUrlRegistration !== undefined
            ? {
                name: installedName,
                type: "user",
                url: options.savedUrlRegistration.url,
                ...(options.savedUrlRegistration.tag !== undefined
                  ? { tag: options.savedUrlRegistration.tag }
                  : {}),
              }
            : spec.type === "npm"
              ? {
                  name: installedName,
                  tag: spec.tag,
                  type: "user",
                }
              : {
                  name: installedName,
                  type: "user",
                  url: spec.url,
                };

        ({ loaded, pluginRoot } = await this.loadAndValidateInstalledPlugin(installedName));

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
      } catch (error) {
        const restoreError = await this.restoreAfterMutationFailure(snapshot);
        if (restoreError !== undefined) {
          throw new Errors.CLIError(formatRestoreFailureMessage(error, restoreError, snapshot));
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

      // Post-commit disposal and operator warnings run strictly outside rollback scope so a
      // cleanup failure never promotes a damaged backup over the committed install.
      await this.disposeSnapshotAfterCommit(snapshot);
      await this.warnIfBlockedScripts(this.config.dataDir, beforeTrust);
      if (spec.type !== "npm") {
        await this.warnIfMissingDeclaredFiles(loaded, pluginRoot);
      }

      return loaded;
    };
    return options.lockHeld ? runInstall() : withDataDirLock(this.config.dataDir, runInstall);
  }

  async link(
    targetPath: string,
    options: { readonly install: boolean; readonly lockHeld?: boolean }
  ): Promise<Config> {
    const resolvedRoot = resolve(targetPath);
    const freshLinkPjson = JSON.parse(
      await readFile(join(resolvedRoot, "package.json"), "utf8")
    ) as Interfaces.PJSON;
    const loaded = await Config.load({
      pjson: freshLinkPjson,
      root: resolvedRoot,
    });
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

    const writeRegistration = () =>
      this.add({
        name: loaded.name,
        root: loaded.root,
        type: "link",
      });
    if (options.lockHeld) {
      await writeRegistration();
    } else {
      await withDataDirLock(this.config.dataDir, writeRegistration);
    }
    return loaded;
  }

  async uninstall(name: string, options: { readonly lockHeld?: boolean } = {}): Promise<void> {
    const runUninstall = async (): Promise<void> => {
      const existing = await this.readRawPjson();
      const plugins = normalizePluginRegistrations(existing?.oclif?.plugins);
      const target = plugins.find((plugin) => plugin.name === name);
      const beforeTrust = readTrustedDependenciesState(existing);

      if (target?.type === "user") {
        this.assertBunRuntime();
        const hasDependencyEntry = Object.hasOwn(existing?.dependencies ?? {}, name);
        const hasInstalledDir = await fileExists(join(this.config.dataDir, "node_modules", name));
        if (hasDependencyEntry || hasInstalledDir) {
          // Do not swallow removal failures for a present package: preserve registration for retry.
          await this.bun.remove([name], { cwd: this.config.dataDir });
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
    };
    if (options.lockHeld) {
      await runUninstall();
    } else {
      await withDataDirLock(this.config.dataDir, runUninstall);
    }
  }

  async update(
    options: { readonly onBlockedManifestDependency?: "error" | "warn" } = {}
  ): Promise<void> {
    this.assertBunRuntime();
    await withDataDirLock(this.config.dataDir, async () => {
      const beforePjson = await this.readRawPjson();
      const allRegistrations = normalizePluginRegistrations(beforePjson?.oclif?.plugins);
      let userPlugins = allRegistrations.filter(
        (plugin): plugin is Extract<PluginRegistration, { type: "user" }> => plugin.type === "user"
      );

      // Bun resolves the entire dependencies table on mutation. Check registered and unregistered
      // entries before early return, snapshotting, alias migration, or Bun launch.
      const manifestBlocker = await preflightBlockingManifestDependencies({
        bin: this.config.bin,
        dataDir: this.config.dataDir,
        pjsonPath: this.pjsonPath,
        dependencies: beforePjson?.dependencies,
        userPlugins,
      });
      if (manifestBlocker !== undefined) {
        if (options.onBlockedManifestDependency === "warn") {
          ux.warn(`${manifestBlocker.message}\n${manifestBlocker.suggestions.join("\n")}`);
          return;
        }
        throw new Errors.CLIError(manifestBlocker.message, {
          suggestions: [...manifestBlocker.suggestions],
        });
      }

      if (userPlugins.length === 0) {
        return;
      }

      // Filter registration-only unsupported active sources BEFORE alias migration so an alias
      // cannot uninstall a record that update must warn on and preserve untouched.
      // Precedence: nonempty `url` is the active source (ignoring any inactive stored `tag`);
      // empty/missing `url` falls through to the stored `tag`.
      const beforeDeps = beforePjson?.dependencies ?? {};
      const eligibleUserPlugins: Extract<PluginRegistration, { type: "user" }>[] = [];
      const parsedUrlSpecs = new Map<string, ParsedPluginSpecifier>();
      for (const plugin of userPlugins) {
        const urlBacked = hasNonEmptyUrl(plugin);
        const badName = invalidSavedPackageNameReason(plugin.name, urlBacked ? "url" : "tag");
        if (badName !== undefined) {
          ux.warn(
            `Skipping update for ${plugin.name}: ${badName} Existing installation and registration were preserved.`
          );
          continue;
        }
        if (urlBacked) {
          try {
            // Replay saved relative file: URLs against dataDir, not caller CWD.
            const parsed = await parsePluginInput(plugin.url, { baseDir: this.config.dataDir });
            parsedUrlSpecs.set(plugin.name, parsed);
          } catch (error) {
            ux.warn(
              `Skipping update for ${plugin.name}: ${error instanceof Error ? error.message : String(error)} Existing installation and registration were preserved.`
            );
            continue;
          }
          eligibleUserPlugins.push(plugin);
          continue;
        }
        const effectiveTag = plugin.tag ?? beforeDeps[plugin.name] ?? "latest";
        const badTag = unsupportedSavedTagReason(effectiveTag);
        if (badTag !== undefined) {
          ux.warn(
            `Skipping update for ${plugin.name}: ${badTag} Existing installation and registration were preserved.`
          );
          continue;
        }
        eligibleUserPlugins.push(plugin);
      }
      if (eligibleUserPlugins.length === 0) {
        return;
      }
      userPlugins = eligibleUserPlugins;

      const beforeTrust = readTrustedDependenciesState(beforePjson);
      const snapshot = await captureDataDirSnapshot(this.config.dataDir);

      try {
        // Migrate deprecated root aliases if declared (only across eligible entries).
        const aliases = this.config.pjson.oclif.aliases ?? {};
        for (const [aliasName, replacement] of Object.entries(aliases)) {
          const match = userPlugins.find((plugin) => plugin.name === aliasName);
          if (!match) continue;
          if (replacement) {
            const parsed = await parsePluginInput(replacement, {
              baseDir: this.config.dataDir,
              expandUnfriendly: (value) => this.maybeUnfriendlyName(value),
            });
            await this.install(parsed, { lockHeld: true });
          }
          await this.uninstall(aliasName, { lockHeld: true });
          userPlugins = userPlugins.filter((plugin) => plugin.name !== aliasName);
        }

        const urlPlugins = userPlugins.filter((plugin) => hasNonEmptyUrl(plugin));
        const inferredUrlPlugins: Extract<PluginRegistration, { type: "user" }>[] = [];
        const explicitUrlPlugins: Extract<PluginRegistration, { type: "user" }>[] = [];
        for (const plugin of urlPlugins) {
          const parsed = parsedUrlSpecs.get(plugin.name);
          if (parsed === undefined) continue;
          if (
            parsed.type === "file" ||
            (parsed.type === "repo" && parsed.aliasName === undefined)
          ) {
            inferredUrlPlugins.push(plugin);
          } else {
            const targetName = parsed.type === "npm" ? parsed.name : parsed.aliasName;
            if (targetName !== plugin.name) {
              throw new Errors.CLIError(
                `Plugin "${plugin.name}" source targets package "${targetName}" instead of "${plugin.name}". Existing installations and registrations were preserved.`
              );
            }
            explicitUrlPlugins.push(plugin);
          }
        }

        // Isolate only sources where Bun infers identity so a rename cannot overwrite a sibling.
        for (const plugin of inferredUrlPlugins) {
          const parsed = parsedUrlSpecs.get(plugin.name);
          if (parsed === undefined) continue;
          if (parsed.type === "file") {
            const localName = await readLocalPackageName(parsed.localPath);
            if (localName !== undefined && localName !== plugin.name) {
              throw new Errors.CLIError(
                `Plugin "${plugin.name}" source resolved to package "${localName}" instead of "${plugin.name}". Existing installations and registrations were preserved.`
              );
            }
          }
          const depsBefore = (await this.readRawPjson())?.dependencies ?? {};
          const spec = parsed.type === "npm" ? `${parsed.name}@${parsed.tag}` : parsed.bunSpecifier;
          await this.bun.add([spec], {
            cwd: this.config.dataDir,
            force: true,
            noCache: true,
          });
          const depsAfter = (await this.readRawPjson())?.dependencies ?? {};
          for (const [depKey, depValue] of Object.entries(depsAfter)) {
            if (depKey === plugin.name) continue;
            if (!Object.hasOwn(depsBefore, depKey) || depsBefore[depKey] !== depValue) {
              throw new Errors.CLIError(
                `Plugin "${plugin.name}" source resolved to unexpected dependency "${depKey}" instead of "${plugin.name}". Existing installations and registrations were preserved.`
              );
            }
          }
        }

        // Preserve batching for URL entries with explicit known package keys.
        if (explicitUrlPlugins.length > 0) {
          const depsBeforeExplicit = (await this.readRawPjson())?.dependencies ?? {};
          const allowedExplicitKeys = new Set([
            ...Object.keys(depsBeforeExplicit),
            ...explicitUrlPlugins.map((plugin) => plugin.name),
          ]);
          const explicitSpecs = explicitUrlPlugins
            .map((plugin) => {
              const parsed = parsedUrlSpecs.get(plugin.name);
              if (parsed === undefined) return undefined;
              return parsed.type === "npm" ? `${parsed.name}@${parsed.tag}` : parsed.bunSpecifier;
            })
            .filter((spec): spec is string => spec !== undefined);
          if (explicitSpecs.length > 0) {
            await this.bun.add(explicitSpecs, {
              cwd: this.config.dataDir,
              force: true,
              noCache: true,
            });
          }
          const depsAfterExplicit = (await this.readRawPjson())?.dependencies ?? {};
          for (const depKey of Object.keys(depsAfterExplicit)) {
            if (!allowedExplicitKeys.has(depKey)) {
              throw new Errors.CLIError(
                `Update added unexpected dependency "${depKey}" to ${this.pjsonPath}. Existing installations and registrations were preserved.`
              );
            }
          }
        }

        const eligibleNpmPlugins = userPlugins.filter((plugin) => !hasNonEmptyUrl(plugin));
        const jitPlugins = this.config.pjson.oclif.jitPlugins ?? {};
        const modifiedPlugins: PluginRegistration[] = [];
        const currentDeps = (await this.readRawPjson())?.dependencies ?? {};
        if (eligibleNpmPlugins.length > 0) {
          const allowedNpmKeys = new Set([
            ...Object.keys(currentDeps),
            ...eligibleNpmPlugins.map((plugin) => plugin.name),
          ]);
          const targets = eligibleNpmPlugins.map((plugin) =>
            normaliseUpdateTag(jitPlugins, modifiedPlugins, plugin, currentDeps[plugin.name])
          );
          await this.bun.add(targets, {
            cwd: this.config.dataDir,
            force: true,
            noCache: true,
          });
          // Bun `add` reuses an existing lockfile resolution when a semver range is already
          // satisfied; run `bun update` for non-exact-semver ranges so ranges advance while exact
          // pins stay unchanged.
          const rangeNames = eligibleNpmPlugins
            .filter((plugin) => {
              const effective = plugin.tag ?? currentDeps[plugin.name] ?? "latest";
              return !isExactSemver(effective);
            })
            .map((plugin) => plugin.name);
          if (rangeNames.length > 0) {
            await this.bun.update(rangeNames, {
              cwd: this.config.dataDir,
              noCache: true,
            });
          }
          const depsAfterNpm = (await this.readRawPjson())?.dependencies ?? {};
          for (const depKey of Object.keys(depsAfterNpm)) {
            if (!allowedNpmKeys.has(depKey)) {
              throw new Errors.CLIError(
                `Update added unexpected dependency "${depKey}" to ${this.pjsonPath}. Existing installations and registrations were preserved.`
              );
            }
          }
        }

        // Validate final installed bytes and resolved dependency keys after the last Bun mutation.
        const afterPjson = await this.readRawPjson();
        const afterDeps = afterPjson?.dependencies ?? {};
        for (const plugin of userPlugins) {
          if (!Object.hasOwn(afterDeps, plugin.name)) {
            throw new Errors.CLIError(
              `Plugin "${plugin.name}" did not resolve under "${plugin.name}" in ${this.pjsonPath}. Existing installations and registrations were preserved.`
            );
          }
          let isExplicitAlias = false;
          if (hasNonEmptyUrl(plugin)) {
            const parsed = parsedUrlSpecs.get(plugin.name);
            isExplicitAlias =
              (parsed?.type === "repo" && parsed.aliasName !== undefined) ||
              (parsed?.type === "npm" && parsed.tag.startsWith("npm:"));
          } else {
            const effective = plugin.tag ?? currentDeps[plugin.name] ?? "latest";
            isExplicitAlias =
              effective.startsWith("npm:") ||
              effective.startsWith("file:") ||
              effective.startsWith("http://") ||
              effective.startsWith("https://") ||
              effective.startsWith("github:");
          }
          await this.validateUpdatedPlugin(plugin.name, {
            requireExactManifestName: !isExplicitAlias,
          });
        }

        // Re-persist normalized registrations and exact trustedDependencies tri-state.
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
      } catch (error) {
        const restoreError = await this.restoreAfterMutationFailure(snapshot);
        if (restoreError !== undefined) {
          throw new Errors.CLIError(formatRestoreFailureMessage(error, restoreError, snapshot));
        }
        throw error;
      }

      // Post-commit disposal and operator warnings run strictly outside rollback scope.
      await this.disposeSnapshotAfterCommit(snapshot);
      await this.warnIfBlockedScripts(this.config.dataDir, beforeTrust);
    });
  }

  private async disposeSnapshotAfterCommit(snapshot: DataDirSnapshot): Promise<void> {
    if (snapshot.nodeModulesBackup === null) return;
    try {
      await cleanupDataDirSnapshot(snapshot);
    } catch (cleanupError) {
      const detail = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
      ux.warn(
        `Plugin operation succeeded, but removing temporary backup ${snapshot.nodeModulesBackup} failed: ${detail}. The backup path was retained.`
      );
    }
  }

  private async restoreAfterMutationFailure(snapshot: DataDirSnapshot): Promise<unknown> {
    try {
      await restoreDataDirSnapshot(snapshot);
      if (!snapshot.hadNodeModulesBefore) {
        // Fresh dataDir with no preexisting node_modules: wipe entire node_modules so no
        // failed transitive or hoisted packages remain.
        await rm(join(this.config.dataDir, "node_modules"), {
          recursive: true,
          force: true,
        });
      } else if (snapshot.nodeModulesBackup !== null) {
        // Restore the exact prior node_modules tree unchanged (preserving preexisting files and
        // trusted postinstall outputs across Bun-lock, npm-lock, and lockless roots).
        await restoreNodeModulesBackup(snapshot);
      }
      await cleanupDataDirSnapshot(snapshot);
      return undefined;
    } catch (restoreError) {
      // Never delete the only prior node_modules backup when rollback itself fails.
      return restoreError;
    }
  }

  private async readFreshInstalledPjson(
    name: string,
    options: { readonly requireExactManifestName?: boolean } = {}
  ): Promise<{ readonly freshPjson: Interfaces.PJSON; readonly pluginRoot: string }> {
    const pluginRoot = join(this.config.dataDir, "node_modules", name);
    let freshPjson: Interfaces.PJSON;
    try {
      freshPjson = JSON.parse(
        await readFile(join(pluginRoot, "package.json"), "utf8")
      ) as Interfaces.PJSON;
    } catch (error) {
      throw new Errors.CLIError(
        `Plugin "${name}" could not be validated after installation: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (typeof freshPjson.name !== "string" || freshPjson.name.trim().length === 0) {
      throw new Errors.CLIError(
        `Plugin "${name}" manifest must declare a non-empty "name". Existing installations and registrations were preserved.`
      );
    }
    if (options.requireExactManifestName && freshPjson.name !== name) {
      throw new Errors.CLIError(
        `Plugin "${name}" source resolved to package "${freshPjson.name}" instead of "${name}". Existing installations and registrations were preserved.`
      );
    }
    return { freshPjson, pluginRoot };
  }

  private async loadAndValidateInstalledPlugin(
    name: string,
    options: { readonly requireExactManifestName?: boolean } = {}
  ): Promise<{ readonly loaded: Config; readonly pluginRoot: string }> {
    const { freshPjson, pluginRoot } = await this.readFreshInstalledPjson(name, options);
    // Pass freshly read package.json so @oclif/core's production JSON cache cannot return a
    // stale prior version's valid=true manifest during same-name forced replacement.
    const loaded = await Config.load({
      devPlugins: false,
      name,
      pjson: freshPjson,
      root: pluginRoot,
      userPlugins: false,
    });
    this.assertValidPlugin(loaded);
    return { loaded, pluginRoot };
  }

  private async validateUpdatedPlugin(
    name: string,
    options: { readonly requireExactManifestName?: boolean } = {}
  ): Promise<void> {
    const { freshPjson, pluginRoot } = await this.readFreshInstalledPjson(name, options);
    // Use public Plugin.load (never Config.load) during update / UPDATE_HOOK so validating an
    // extension in-process cannot overwrite Oclif's shared rootPlugin or exitCodes cache.
    const plugin = new Plugin({
      isRoot: true,
      name,
      pjson: freshPjson,
      root: pluginRoot,
      type: "user",
    });
    await plugin.load();
    this.assertValidPlugin(plugin);
  }

  assertValidPlugin(plugin: { readonly valid: boolean }): true {
    if (plugin.valid === true) return true;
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
    const localDirPackageName =
      spec.type === "file" ? await readLocalPackageName(spec.localPath) : undefined;
    const matched = matchInstalledPackageNameFromDeps(
      spec,
      beforeDeps,
      afterDeps,
      localDirPackageName
    );
    if (matched !== undefined) return matched;
    throw new Errors.CLIError(`Could not determine installed plugin package name for ${spec.url}.`);
  }
}

export function matchInstalledPackageNameFromDeps(
  spec: Extract<ParsedPluginSpecifier, { type: "file" | "repo" }>,
  beforeDeps: Readonly<Record<string, string>>,
  afterDeps: Readonly<Record<string, string>>,
  localDirPackageName?: string
): string | undefined {
  // 1. Prefer a newly added dependency key.
  const added = Object.keys(afterDeps).filter((key) => !Object.hasOwn(beforeDeps, key));
  if (added.length === 1 && added[0] !== undefined) return added[0];

  // 2. If reinstalling a local directory, use its package.json name directly.
  if (localDirPackageName !== undefined && Object.hasOwn(afterDeps, localDirPackageName)) {
    return localDirPackageName;
  }

  // 3. Match by changed dependency value.
  const changed = Object.keys(afterDeps).filter((key) => afterDeps[key] !== beforeDeps[key]);
  if (changed.length === 1 && changed[0] !== undefined) return changed[0];

  // 4. Only use explicit parsed aliasName for verified `pkg@source` forms (never plain SCP `user@host`).
  if (
    spec.type === "repo" &&
    spec.aliasName !== undefined &&
    Object.hasOwn(afterDeps, spec.aliasName)
  ) {
    return spec.aliasName;
  }

  // 5a. Exact dependency value match across ALL entries first (authoritative for unchanged SCP & ssh://).
  for (const [name, value] of Object.entries(afterDeps)) {
    if (value === spec.url || value === spec.bunSpecifier) return name;
  }

  // 5b. Fallback matching for non-SCP/non-ssh:// legacy transports. Never allow textual prefix
  //     matching to collide across distinct SCP or ssh:// repository paths.
  const isPlainSshOrScp =
    spec.type === "repo" &&
    spec.aliasName === undefined &&
    (spec.url.startsWith("ssh://") ||
      (!spec.url.includes("://") && spec.url.includes("@") && spec.url.includes(":")));
  if (isPlainSshOrScp) {
    return undefined;
  }

  const targetBase = spec.type === "file" ? parse(spec.localPath).base : "";
  const normalizedRepoUrl = spec.type === "repo" ? spec.url.replace(/^git\+/u, "") : "";
  for (const [name, value] of Object.entries(afterDeps)) {
    if (spec.type === "file" && targetBase.length > 0 && value.endsWith(targetBase)) {
      return name;
    }
    if (spec.type === "repo" && value.replace(/^git\+/u, "") === normalizedRepoUrl) {
      return name;
    }
    if (
      spec.type === "repo" &&
      !spec.url.startsWith("git+ssh://") &&
      value.includes(normalizedRepoUrl)
    ) {
      return name;
    }
  }

  return undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

type HostedShorthand = "github:" | "gitlab:" | "bitbucket:";
type HostedConflictReplayKind = "HTTPS" | "HTTP" | "SCP";

type BlockingManifestDependency = {
  readonly name: string;
  readonly source:
    | "git+file://"
    | "git://"
    | "leading-dash Git ref"
    | `${HostedShorthand} conflicts with ${HostedConflictReplayKind} replay`;
};

async function findUnsupportedManifestDependencies(
  dependencies: Readonly<Record<string, string>> | undefined,
  registeredUsers: ReadonlyMap<string, Extract<PluginRegistration, { type: "user" }>>,
  dataDir: string
): Promise<readonly BlockingManifestDependency[]> {
  if (!dependencies) return [];
  const blocking: BlockingManifestDependency[] = [];
  for (const [name, spec] of Object.entries(dependencies)) {
    if (typeof spec !== "string") continue;
    const scheme = unsupportedGitScheme(spec);
    if (scheme !== undefined) {
      blocking.push({ name, source: scheme });
    } else if (invalidGitRefReason(spec) !== undefined) {
      blocking.push({ name, source: "leading-dash Git ref" });
    } else {
      const registration = registeredUsers.get(name);
      if (registration === undefined || !hasNonEmptyUrl(registration)) continue;
      if (invalidSavedPackageNameReason(registration.name, "url") !== undefined) continue;
      const conflict = await conflictingHostedShorthand(spec, registration.url, dataDir);
      if (conflict !== undefined) {
        blocking.push({
          name,
          source: `${conflict.shorthand} conflicts with ${conflict.kind} replay`,
        });
      }
    }
  }
  return blocking;
}

async function conflictingHostedShorthand(
  dependency: string,
  savedUrl: string,
  dataDir: string
): Promise<
  { readonly shorthand: HostedShorthand; readonly kind: HostedConflictReplayKind } | undefined
> {
  const source = dependency.trim();
  const prefix = source.slice(0, source.indexOf(":") + 1);
  if (prefix !== "github:" && prefix !== "gitlab:" && prefix !== "bitbucket:") return undefined;

  try {
    const saved = await parsePluginInput(savedUrl, { baseDir: dataDir });
    const replay = hostedReplayIdentity(saved);
    if (replay === undefined) return undefined;
    const hosted = await parsePluginInput(source, { baseDir: dataDir });
    const hostedIdentity = hostedReplayIdentity(hosted);
    return hostedIdentity !== undefined && replay.identity === hostedIdentity.identity
      ? { shorthand: prefix, kind: replay.kind }
      : undefined;
  } catch {
    // The registration preflight reports invalid saved URLs. They cannot replay cleanly.
    return undefined;
  }
}

function hostedReplayIdentity(
  spec: ParsedPluginSpecifier
): { readonly identity: string; readonly kind: HostedConflictReplayKind } | undefined {
  if (spec.type !== "repo") return undefined;
  const offset = spec.aliasName === undefined ? 0 : spec.aliasName.length + 1;
  const raw = spec.bunSpecifier.slice(offset);
  if (raw.startsWith("ssh://") || raw.startsWith("git+ssh://")) {
    return undefined;
  }
  const httpCandidate = raw.replace(/^git\+(https?:\/\/)/u, "$1");
  if (httpCandidate.startsWith("https://") || httpCandidate.startsWith("http://")) {
    const url = URL.parse(httpCandidate);
    if (url === null) return undefined;
    const host = url.host.toLowerCase().replace(/^www\./u, "");
    const normalizedPath = normalizeHostedRepositoryPath(host, url.pathname);
    return {
      identity: `${host}${normalizedPath}`,
      kind: httpCandidate.startsWith("https://") ? "HTTPS" : "HTTP",
    };
  }
  const withoutFragment = raw.includes("#") ? raw.slice(0, raw.indexOf("#")) : raw;
  const scpMatch = /^[^@\s]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*):(.+)$/u.exec(withoutFragment);
  if (scpMatch?.[1] && scpMatch[2]) {
    const host = scpMatch[1].toLowerCase().replace(/^www\./u, "");
    const normalizedPath = normalizeHostedRepositoryPath(host, `/${scpMatch[2]}`);
    return { identity: `${host}${normalizedPath}`, kind: "SCP" };
  }
  return undefined;
}

function normalizeHostedRepositoryPath(host: string, rawPath: string): string {
  const cleaned = `/${rawPath
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "")
    .replace(/\.git$/u, "")}`;
  if (host === "github.com" || host === "gitlab.com" || host === "bitbucket.org") {
    return cleaned.toLowerCase();
  }
  return cleaned;
}

function formatRestoreFailureMessage(
  primaryError: unknown,
  restoreError: unknown,
  snapshot: DataDirSnapshot
): string {
  const primaryMsg = primaryError instanceof Error ? primaryError.message : String(primaryError);
  const restoreMsg = restoreError instanceof Error ? restoreError.message : String(restoreError);
  const backupNote =
    snapshot.nodeModulesBackup !== null
      ? `\nPrior node_modules backup was retained at ${snapshot.nodeModulesBackup}.`
      : "";
  return `${primaryMsg}\nAdditionally, restoring prior plugin state failed: ${restoreMsg}${backupNote}`;
}

async function readLocalPackageName(localPath: string): Promise<string | undefined> {
  try {
    const stats = await stat(localPath);
    if (stats.isDirectory()) {
      const parsed = JSON.parse(await readFile(join(localPath, "package.json"), "utf8")) as {
        name?: unknown;
      };
      return typeof parsed.name === "string" && parsed.name.length > 0 ? parsed.name : undefined;
    }
    if (!stats.isFile() || typeof Bun === "undefined") return undefined;
    const archive = new Bun.Archive(await Bun.file(localPath).arrayBuffer());
    const entries = await archive.files("**/package.json");
    for (const [entryPath, file] of entries) {
      const normalized = entryPath.replace(/^\.\//u, "");
      if (normalized !== "package/package.json" && normalized !== "package.json") continue;
      const parsed = (await file.json()) as { name?: unknown };
      return typeof parsed.name === "string" && parsed.name.length > 0 ? parsed.name : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
