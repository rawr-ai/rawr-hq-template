import { lstat, readFile, rm } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { Args, Command, Errors, Flags, type Hook, type Interfaces, Plugin, ux } from "@oclif/core";

import { determineLogLevel } from "./bun-runner.js";
import {
  ExternalPluginsManager,
  hasNonEmptyUrl,
  preflightBlockingManifestDependencies,
} from "./manager.js";
import {
  invalidSavedPackageNameReason,
  parsePluginInput,
  stripTrailingTag,
  unsupportedSavedTagReason,
  unsupportedSpecifierReason,
} from "./specifier.js";
import { withDataDirLock } from "./state.js";

async function pathEntryExists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function sortBy<T>(items: readonly T[], selector: (item: T) => string): T[] {
  return [...items].sort((left, right) => selector(left).localeCompare(selector(right)));
}

function trimUntil(fsPath: string, segment: string): string {
  const parts = fsPath.split(sep);
  let lastIndex = -1;
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i] === segment) lastIndex = i;
  }
  return lastIndex === -1 ? fsPath : parts.slice(0, lastIndex + 1).join(sep);
}

type PluginWithChildren = Interfaces.Plugin & {
  readonly children?: readonly PluginWithChildren[];
};

function summarizePluginJson(plugin: Interfaces.Plugin): Record<string, unknown> {
  return {
    alias: plugin.alias,
    commandIDs: plugin.commandIDs,
    hooks: plugin.hooks,
    name: plugin.name,
    root: plugin.root,
    ...(plugin.tag !== undefined ? { tag: plugin.tag } : {}),
    topics: plugin.topics,
    type: plugin.type,
    valid: plugin.valid,
    version: plugin.version,
  };
}

export class PluginsCommand extends Command {
  static override id = "plugins";
  static override description = "List installed plugins.";
  static override enableJsonFlag = true;
  static override examples = ["<%= config.bin %> <%= command.id %>"];
  static override flags = {
    core: Flags.boolean({ description: "Show core plugins." }),
  };

  async run(): Promise<readonly Record<string, unknown>[]> {
    const { flags } = await this.parse(PluginsCommand);
    const manager = new ExternalPluginsManager({ config: this.config });

    let plugins = sortBy(this.config.getPluginsList(), (plugin) =>
      manager.friendlyName(plugin.name)
    );
    if (!flags.core) {
      plugins = plugins.filter((plugin) => plugin.type !== "core" && plugin.type !== "dev");
    }
    if (plugins.length === 0 && !this.jsonEnabled()) {
      this.log("No plugins installed.");
    }

    const allPlugins = this.config.getPluginsList();
    const userAndLinked = new Set(
      allPlugins
        .filter((plugin) => plugin.type === "user" || plugin.type === "link")
        .map((plugin) => plugin.name)
    );
    const jitPluginsConfig = this.config.pjson.oclif.jitPlugins ?? {};
    const jitPlugins = sortBy(
      Object.entries(jitPluginsConfig)
        .map(([name, version]) => ({ name, type: "jit", version }))
        .filter((plugin) => !userAndLinked.has(plugin.name)),
      (plugin) => plugin.name
    );

    if (!this.jsonEnabled()) {
      const rootPlugin = plugins.find((plugin) => plugin.root === this.config.root);
      for (const plugin of plugins.filter((entry) => !entry.parent) as PluginWithChildren[]) {
        if (plugin.name === rootPlugin?.name) continue;
        this.log(this.formatPlugin(manager, plugin));
        this.displayChildren(manager, plugin.children ?? [], "");
      }
      if (jitPlugins.length > 0) {
        this.log("\nUninstalled JIT Plugins:");
        for (const { name, version } of jitPlugins) {
          this.log(`${manager.friendlyName(name)} ${version}`);
        }
      }
    }

    return [
      ...plugins.filter((plugin) => !plugin.parent).map((plugin) => summarizePluginJson(plugin)),
      ...jitPlugins,
    ];
  }

  private displayChildren(
    manager: ExternalPluginsManager,
    children: readonly PluginWithChildren[],
    indent: string
  ): void {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i]!;
      const isLast = i === children.length - 1;
      const prefix = isLast ? "└─ " : "├─ ";
      this.log(`${indent}${prefix}${this.formatPlugin(manager, child)}`);
      if (child.children && child.children.length > 0) {
        this.displayChildren(manager, child.children, `${indent}${isLast ? "   " : "│  "}`);
      }
    }
  }

  private formatPlugin(manager: ExternalPluginsManager, plugin: Interfaces.Plugin): string {
    let output = `${manager.friendlyName(plugin.name)} ${plugin.version}`;
    if (plugin.type !== "user") output += ` (${plugin.type})`;
    if (plugin.type === "link") output += ` ${plugin.root}`;
    else if (plugin.tag && plugin.tag !== "latest") output += ` (${String(plugin.tag)})`;
    return output;
  }
}

export class PluginsInspectCommand extends Command {
  static override id = "plugins:inspect";
  static override args = {
    plugin: Args.string({
      default: ".",
      description: "Plugin to inspect.",
      required: true,
    }),
  };
  static override description = "Displays installation properties of a plugin.";
  static override enableJsonFlag = true;
  static override examples = [
    '<%= config.bin %> <%= command.id %> <%- config.pjson.oclif.examplePlugin || "myplugin" %> ',
  ];
  static override flags = {
    help: Flags.help({ char: "h" }),
    verbose: Flags.boolean({ char: "v" }),
  };
  static override strict = false;
  static override usage = "plugins:inspect PLUGIN...";

  async run(): Promise<readonly Record<string, unknown>[]> {
    const { argv, flags } = await this.parse(PluginsInspectCommand);
    const manager = new ExternalPluginsManager({
      config: this.config,
      logLevel: determineLogLevel(this.config, flags, "silent"),
    });
    const aliases = this.config.pjson.oclif.aliases ?? {};
    const inspected: Record<string, unknown>[] = [];

    for (const rawArg of argv) {
      let name = String(rawArg);
      if (name === ".") {
        const pkgJson = JSON.parse(await readFile("package.json", "utf8")) as { name: string };
        name = pkgJson.name;
      }
      if (aliases[name] === null) {
        this.error(`${name} is blocked`);
      }
      name = aliases[name] ?? name;
      const pluginName = await manager.maybeUnfriendlyName(name);
      inspected.push(await this.inspectOne(pluginName, flags.verbose));
    }

    return inspected;
  }

  private findPlugin(pluginName: string): Interfaces.Plugin {
    const pluginConfig = this.config.getPluginsList().find((plugin) => plugin.name === pluginName);
    if (pluginConfig) return pluginConfig;
    if (this.config.pjson.oclif.jitPlugins?.[pluginName]) {
      this.warn(
        `Plugin ${pluginName} is a JIT plugin. It will be installed the first time you run one of its commands.`
      );
    }
    throw new Errors.CLIError(`${pluginName} not installed`);
  }

  private async findDep(
    plugin: Interfaces.Plugin,
    dependency: string
  ): Promise<{ readonly pkgPath: string | null; readonly version: string | null }> {
    const depPath = join(...dependency.split("/"));
    let start = join(plugin.root, "node_modules");
    const paths = [start];
    while ((start.match(/node_modules/gu) ?? []).length > 1) {
      start = trimUntil(dirname(start), "node_modules");
      paths.push(start);
    }
    for (const base of paths) {
      try {
        const fullPath = join(base, depPath);
        const pkgJson = JSON.parse(await readFile(join(fullPath, "package.json"), "utf8")) as {
          version?: string;
        };
        return { pkgPath: fullPath, version: pkgJson.version ?? null };
      } catch {
        // Continue searching upward.
      }
    }
    return { pkgPath: null, version: null };
  }

  private async inspectOne(pluginName: string, verbose: boolean): Promise<Record<string, unknown>> {
    const plugin = this.findPlugin(pluginName);
    const depsJson: Record<
      string,
      { readonly from: string | undefined; readonly version: string }
    > = {};
    const depLines: string[] = [];

    for (const dep of sortBy(Object.keys({ ...plugin.pjson.dependencies }), (entry) => entry)) {
      const { pkgPath, version } = await this.findDep(plugin, dep);
      if (!version) continue;
      const from = plugin.pjson.dependencies?.[dep];
      const versionMsg = from ? `${from} => ${version}` : version;
      depLines.push(verbose ? `${dep} ${versionMsg} ${pkgPath}` : `${dep} ${versionMsg}`);
      depsJson[dep] = { from, version };
    }

    if (!this.jsonEnabled()) {
      this.log(plugin.name);
      this.log(`  version ${plugin.version}`);
      if (plugin.tag) this.log(`  tag ${plugin.tag}`);
      if (plugin.pjson.homepage) this.log(`  homepage ${plugin.pjson.homepage}`);
      this.log(`  location ${plugin.root}`);
      this.log("  commands");
      for (const commandId of sortBy(plugin.commandIDs, (id) => id)) {
        this.log(`    ${commandId}`);
      }
      if (depLines.length > 0) {
        this.log("  dependencies");
        for (const line of depLines) {
          this.log(`    ${line}`);
        }
      }
    }

    return { ...summarizePluginJson(plugin), pjson: plugin.pjson, deps: depsJson };
  }
}

export class PluginsInstallCommand extends Command {
  static override id = "plugins:install";
  static override aliases = ["plugins:add"];
  static override args = {
    plugin: Args.string({ description: "Plugin to install.", required: true }),
  };
  static override description = `Uses Bun to install plugins.

Installation of a user-installed plugin will override a core plugin.

Use the <%= config.scopedEnvVarKey('NPM_LOG_LEVEL') %> environment variable to set the log level.
Use the <%= config.scopedEnvVarKey('NPM_REGISTRY') %> environment variable to set the package registry.`;
  static override enableJsonFlag = true;
  static override examples = [
    {
      command:
        '<%= config.bin %> <%= command.id %> <%- config.pjson.oclif.examplePlugin || "myplugin" %> ',
      description: "Install a plugin from the package registry.",
    },
    {
      command: "<%= config.bin %> <%= command.id %> https://github.com/someuser/someplugin",
      description: "Install a plugin from a Git URL.",
    },
    {
      command: "<%= config.bin %> <%= command.id %> someuser/someplugin",
      description: "Install a plugin from a GitHub slug.",
    },
  ];
  static override flags = {
    force: Flags.boolean({
      char: "f",
      description: "Force Bun to fetch remote resources even if a local copy exists on disk.",
    }),
    help: Flags.help({ char: "h" }),
    jit: Flags.boolean({
      hidden: true,
      async parse(input, ctx) {
        if (input === false || input === undefined) return input;
        const requested = ctx.argv.filter((arg) => !arg.startsWith("-"));
        if (requested.length === 0) return input;
        const jitPluginsConfig = ctx.config.pjson.oclif.jitPlugins ?? {};
        if (Object.keys(jitPluginsConfig).length === 0) return input;
        const manager = new ExternalPluginsManager({ config: ctx.config });
        const nonJit: string[] = [];
        for (const plugin of requested) {
          const expanded = await manager.maybeUnfriendlyName(stripTrailingTag(plugin));
          if (!jitPluginsConfig[expanded]) nonJit.push(expanded);
        }
        if (nonJit.length > 0) {
          throw new Errors.CLIError(
            `The following plugins are not JIT plugins: ${nonJit.join(", ")}`
          );
        }
        return input;
      },
    }),
    silent: Flags.boolean({
      char: "s",
      description: "Silences package manager output.",
      exclusive: ["verbose"],
    }),
    verbose: Flags.boolean({
      char: "v",
      description: "Show verbose package manager output.",
      exclusive: ["silent"],
    }),
  };
  static override strict = false;
  static override summary = "Installs a plugin into <%= config.bin %>.";

  async run(): Promise<readonly Record<string, unknown>[]> {
    const { argv, flags } = await this.parse(PluginsInstallCommand);
    const manager = new ExternalPluginsManager({
      config: this.config,
      logLevel: determineLogLevel(this.config, flags, "notice"),
    });
    manager.assertBunRuntime();

    const aliases = this.config.pjson.oclif.aliases ?? {};
    const count = argv.length;
    const installed: Record<string, unknown>[] = [];

    for (const rawArg of argv) {
      let input = String(rawArg);
      if (aliases[input] === null) {
        this.error(`${input} is blocked`);
      }
      input = aliases[input] || input;

      if (input === this.config.name) {
        const msg = `Ignoring top-level CLI plugin ${this.config.name}.`;
        if (count === 1) this.error(msg);
        else this.warn(msg);
        continue;
      }

      let spec = await parsePluginInput(input, {
        expandUnfriendly: (name) => manager.maybeUnfriendlyName(name),
      });

      if (spec.type === "npm" && flags.jit) {
        const jitVersion = this.config.pjson.oclif.jitPlugins?.[spec.name];
        if (jitVersion) {
          if (spec.explicitTag) {
            this.warn(
              `--jit flag is present alongside a tag. Ignoring tag ${spec.tag} and using the version specified in package.json (${jitVersion}).`
            );
          }
          spec = { ...spec, tag: jitVersion };
        } else {
          this.warn(
            `--jit flag is present but ${spec.name} is not a JIT plugin. Installing ${spec.tag} instead.`
          );
        }
      }

      const hookPlugin =
        spec.type === "npm"
          ? { name: spec.name, tag: spec.tag, type: "npm" as const }
          : { type: "repo" as const, url: spec.url };
      await this.config.runHook("plugins:preinstall", { plugin: hookPlugin });

      const displayTarget =
        spec.type === "npm" ? `${manager.friendlyName(spec.name)}@${spec.tag}` : spec.url;

      let loaded;
      try {
        if (!this.jsonEnabled() && !flags.silent) {
          ux.action.start(`${this.config.name}: Installing plugin ${displayTarget}`);
        }
        loaded = await manager.install(spec, { force: flags.force });
      } catch (error) {
        if (!this.jsonEnabled() && !flags.silent) {
          ux.action.stop("failed");
        }
        throw error;
      }

      const pluginInstance = new Plugin(loaded);
      await pluginInstance.load();
      this.config.plugins.set(pluginInstance.name, pluginInstance);
      await this.config.runHook("plugins:postinstall", {});
      if (!this.jsonEnabled() && !flags.silent) {
        ux.action.stop(`installed v${loaded.version}`);
      }
      installed.push({
        name: loaded.name,
        version: loaded.version,
        root: loaded.root,
        type: "user",
      });
    }

    return installed;
  }
}

export class PluginsLinkCommand extends Command {
  static override id = "plugins:link";
  static override args = {
    path: Args.string({
      default: ".",
      description: "path to plugin",
      name: "path",
      required: true,
    }),
  };
  static override description =
    `Installation of a linked plugin will override a user-installed or core plugin.

e.g. If you have a user-installed or core plugin that has a 'hello' command, installing a linked plugin with a 'hello' command will override the user-installed or core plugin implementation. This is useful for development work.
`;
  static override examples = [
    '<%= config.bin %> <%= command.id %> <%- config.pjson.oclif.examplePlugin || "myplugin" %> ',
  ];
  static override flags = {
    help: Flags.help({ char: "h" }),
    install: Flags.boolean({
      allowNo: true,
      default: true,
      description: "Install dependencies after linking the plugin.",
    }),
    verbose: Flags.boolean({ char: "v" }),
  };
  static override summary = "Links a plugin into the CLI for development.";

  async run(): Promise<void> {
    const { args, flags } = await this.parse(PluginsLinkCommand);
    const manager = new ExternalPluginsManager({
      config: this.config,
      logLevel: determineLogLevel(this.config, flags, "silent"),
    });
    ux.action.start(`${this.config.name}: Linking plugin ${args.path}`);
    try {
      await manager.link(args.path, { install: flags.install });
    } catch (error) {
      ux.action.stop("failed");
      throw error;
    }
    ux.action.stop();
  }
}

export class PluginsResetCommand extends Command {
  static override id = "plugins:reset";
  static override flags = {
    hard: Flags.boolean({
      summary:
        "Delete node_modules and package manager related files in addition to uninstalling plugins.",
    }),
    reinstall: Flags.boolean({
      summary: "Reinstall all plugins after uninstalling.",
    }),
  };
  static override summary = "Remove all user-installed and linked plugins.";

  async run(): Promise<void> {
    const { flags } = await this.parse(PluginsResetCommand);
    const manager = new ExternalPluginsManager({ config: this.config });
    manager.assertBunRuntime();

    await withDataDirLock(this.config.dataDir, async () => {
      const rawPjson = await manager.readRawPjson();
      const userPlugins = await manager.list();
      const preservedTrust = await manager.readTrustedState();

      // Preflight real manifest blockers TOGETHER first (shared across update/hook/reset), then
      // preflight individual saved registrations (url-first active source; empty url falls through
      // to tag) before mutating or deleting any dataDir files or invoking Bun.
      if (flags.reinstall) {
        const modeLabel = flags.hard
          ? "plugins:reset --hard --reinstall"
          : "plugins:reset --reinstall";
        const userEntries = userPlugins.filter(
          (entry): entry is Extract<(typeof userPlugins)[number], { type: "user" }> =>
            entry.type === "user"
        );
        const manifestBlocker = await preflightBlockingManifestDependencies({
          bin: this.config.bin,
          dataDir: this.config.dataDir,
          pjsonPath: manager.pjsonPath,
          dependencies: rawPjson?.dependencies,
          userPlugins: userEntries,
        });
        if (manifestBlocker !== undefined) {
          throw new Errors.CLIError(manifestBlocker.message, {
            suggestions: [...manifestBlocker.suggestions],
          });
        }

        for (const plugin of userEntries) {
          const urlBacked = hasNonEmptyUrl(plugin);
          const badName = invalidSavedPackageNameReason(plugin.name, urlBacked ? "url" : "tag");
          if (badName !== undefined) {
            throw new Errors.CLIError(
              `Cannot run ${modeLabel} because saved plugin "${plugin.name}" has an invalid name. ${badName}`
            );
          }
          if (urlBacked) {
            const unsupported = unsupportedSpecifierReason(plugin.url);
            if (unsupported !== undefined) {
              throw new Errors.CLIError(
                `Cannot run ${modeLabel} because saved plugin "${plugin.name}" uses an unsupported source: ${unsupported} Remove it with "${this.config.bin} plugins uninstall ${plugin.name}" or run "${this.config.bin} plugins reset --hard" without "--reinstall".`
              );
            }
            await parsePluginInput(plugin.url, { baseDir: this.config.dataDir });
            continue;
          }
          if (plugin.tag !== undefined) {
            const badTag = unsupportedSavedTagReason(plugin.tag);
            if (badTag !== undefined) {
              throw new Errors.CLIError(
                `Cannot run ${modeLabel} because saved plugin "${plugin.name}" uses an unsupported tag: ${badTag} Remove it with "${this.config.bin} plugins uninstall ${plugin.name}" or run "${this.config.bin} plugins reset --hard" without "--reinstall".`
              );
            }
          }
        }
      }

      this.log(`Found ${userPlugins.length} plugin${userPlugins.length === 1 ? "" : "s"}:`);
      for (const plugin of userPlugins) {
        const version = this.config.plugins.get(plugin.name)?.version ?? "";
        this.log(`- ${plugin.name} ${version} (${plugin.type})`.replace(/\s+/gu, " "));
      }

      if (flags.hard) {
        // Delete node_modules and lockfiles sequentially before touching package.json so a
        // mid-cleanup failure preserves prior registrations and trustedDependencies for retry.
        // For --reinstall, keep the old manifest until an atomic seed replacement succeeds;
        // plain --hard unlinks package.json last.
        const cleanupTargets = [
          join(this.config.dataDir, "node_modules"),
          join(this.config.dataDir, "bun.lock"),
          join(this.config.dataDir, "bun.lockb"),
          join(this.config.dataDir, "yarn.lock"),
          join(this.config.dataDir, "package-lock.json"),
          ...(flags.reinstall ? [] : [join(this.config.dataDir, "package.json")]),
        ];
        const removedFiles: string[] = [];
        try {
          for (const file of cleanupTargets) {
            if (!(await pathEntryExists(file))) continue;
            await rm(file, { force: true, recursive: true });
            removedFiles.push(file);
          }
          if (flags.reinstall) {
            // Atomically replace package.json with the clean seed retaining exact trust tri-state
            // so a write failure never leaves retry without prior registrations or trust.
            await manager.resetManifestAtomically(preservedTrust);
          }
        } finally {
          if (removedFiles.length > 0) {
            this.log("Removed the following files:");
            for (const file of removedFiles) {
              this.log(`- ${file}`);
            }
          }
        }
        for (const plugin of userPlugins) {
          this.log(`${plugin.type === "link" ? "Unlinked" : "Uninstalled"} ${plugin.name}`);
        }
      } else {
        for (const plugin of userPlugins) {
          try {
            await manager.uninstall(plugin.name, { lockHeld: true });
            this.log(`${plugin.type === "link" ? "Unlinked" : "Uninstalled"} ${plugin.name}`);
          } catch {
            this.warn(`Failed to uninstall ${plugin.name}`);
          }
        }
      }

      if (flags.reinstall) {
        this.log("Reinstall flag passed:");
        for (const plugin of userPlugins) {
          if (plugin.type === "link") {
            try {
              // Relink with dependency installation disabled so linked roots stay unchanged.
              const relinked = await manager.link(plugin.root, { install: false, lockHeld: true });
              this.log(`Relinked ${plugin.name} -> ${relinked.version}`);
            } catch {
              this.warn(`Failed to relink ${plugin.name}`);
            }
          } else {
            try {
              // Nonempty url is the active source (preserving any stored inactive tag byte-for-byte);
              // empty/missing url falls through to tag. Replay relative file: URLs against dataDir.
              if (hasNonEmptyUrl(plugin)) {
                const spec = await parsePluginInput(plugin.url, { baseDir: this.config.dataDir });
                const reinstalled = await manager.install(spec, {
                  force: true,
                  lockHeld: true,
                  savedUrlRegistration: {
                    url: plugin.url,
                    ...(plugin.tag !== undefined ? { tag: plugin.tag } : {}),
                  },
                });
                this.log(
                  `Reinstalled ${plugin.name} (${plugin.url.trim()}) -> ${reinstalled.version}`
                );
              } else {
                const spec = {
                  type: "npm" as const,
                  name: plugin.name,
                  tag: plugin.tag ?? "latest",
                  explicitTag: plugin.tag !== undefined,
                };
                const reinstalled = await manager.install(spec, {
                  force: true,
                  lockHeld: true,
                });
                const suffix = plugin.tag ? `@${plugin.tag}` : "";
                this.log(`Reinstalled ${plugin.name}${suffix} -> ${reinstalled.version}`);
              }
            } catch {
              this.warn(`Failed to reinstall ${plugin.name}`);
            }
          }
        }
      }
    });
  }
}

export class PluginsUninstallCommand extends Command {
  static override id = "plugins:uninstall";
  static override aliases = ["plugins:unlink", "plugins:remove"];
  static override args = {
    plugin: Args.string({ description: "plugin to uninstall" }),
  };
  static override description = "Removes a plugin from the CLI.";
  static override examples = [
    '<%= config.bin %> <%= command.id %> <%- config.pjson.oclif.examplePlugin || "myplugin" %>',
  ];
  static override flags = {
    help: Flags.help({ char: "h" }),
    verbose: Flags.boolean({ char: "v" }),
  };
  static override strict = false;

  async run(): Promise<void> {
    const { argv, flags } = await this.parse(PluginsUninstallCommand);
    const manager = new ExternalPluginsManager({
      config: this.config,
      logLevel: determineLogLevel(this.config, flags, "silent"),
    });

    const targets = argv.length === 0 ? ["."] : argv.map((arg) => String(arg));
    const removed: string[] = [];

    for (const rawPlugin of targets) {
      const stripped = stripTrailingTag(rawPlugin);
      const friendly = manager.friendlyName(stripped);
      const match = await manager.hasPlugin(stripped);
      if (!match) {
        const installed = this.config
          .getPluginsList()
          .find((entry) => entry.name === rawPlugin || entry.name === stripped);
        if (installed?.parent) {
          this.error(
            `${friendly} is installed via plugin ${installed.parent.name}, uninstall ${installed.parent.name} instead`
          );
        }
        this.error(`${friendly} is not installed`);
      }

      const displayName = friendly === "." ? match.name : friendly;
      ux.action.start(`${this.config.name}: Uninstalling ${displayName}`);
      try {
        await manager.uninstall(match.name);
        removed.push(match.name);
      } catch (error) {
        ux.action.stop("failed");
        throw error;
      }
      ux.action.stop();
    }

    for (const name of removed) {
      this.config.plugins.delete(name);
    }
    await this.config.runHook("plugins:postuninstall", {});
  }
}

export class PluginsUpdateCommand extends Command {
  static override id = "plugins:update";
  static override description = "Update installed plugins.";
  static override flags = {
    help: Flags.help({ char: "h" }),
    verbose: Flags.boolean({ char: "v" }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(PluginsUpdateCommand);
    const manager = new ExternalPluginsManager({
      config: this.config,
      logLevel: determineLogLevel(this.config, flags, "silent"),
    });
    manager.assertBunRuntime();
    ux.action.start(`${this.config.name}: Updating plugins`);
    try {
      await manager.update();
    } catch (error) {
      ux.action.stop("failed");
      throw error;
    }
    ux.action.stop();
  }
}

export const UPDATE_HOOK: Hook<"update"> = async function () {
  const manager = new ExternalPluginsManager({ config: this.config });
  try {
    await manager.update({ onBlockedManifestDependency: "warn" });
  } catch (error) {
    if (error instanceof Errors.CLIError) throw error;
    if (error instanceof Error) {
      this.error(error.message);
    }
    throw error;
  }
};

export const EXTERNAL_PLUGIN_COMMANDS = [
  ["plugins", PluginsCommand],
  ["plugins:inspect", PluginsInspectCommand],
  ["plugins:install", PluginsInstallCommand],
  ["plugins:link", PluginsLinkCommand],
  ["plugins:reset", PluginsResetCommand],
  ["plugins:uninstall", PluginsUninstallCommand],
  ["plugins:update", PluginsUpdateCommand],
] as const satisfies readonly (readonly [string, Command.Class])[];
