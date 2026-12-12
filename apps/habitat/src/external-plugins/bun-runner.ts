import { spawn } from "node:child_process";
import type { Interfaces } from "@oclif/core";
import { Errors, ux } from "@oclif/core";

import { invalidBunAddSpecifierReason } from "./specifier.js";

export type ExternalPluginLogLevel = "notice" | "silent" | "verbose";

export interface BunCommandResult {
  readonly stdout: string;
  readonly stderr: string;
}

export interface BunExecOptions {
  readonly cwd: string;
  readonly logLevel?: ExternalPluginLogLevel;
  readonly registry?: string;
}

/** Verify we are running inside Bun and return the exact executing Bun binary path. */
export function resolveExactBunExecutable(): string {
  if (typeof process.versions.bun !== "string" || process.versions.bun.length === 0) {
    throw new Errors.CLIError(
      "External CLI extension mutations require the Bun runtime executing habitat."
    );
  }
  return process.execPath;
}

export function determineLogLevel(
  config: Interfaces.Config,
  flags: Readonly<{ silent?: boolean; verbose?: boolean }>,
  defaultLevel: ExternalPluginLogLevel = "notice"
): ExternalPluginLogLevel {
  if (flags.silent) return "silent";
  if (flags.verbose) return "verbose";
  const envLevel = config.scopedEnvVar("NPM_LOG_LEVEL")?.trim().toLowerCase();
  if (envLevel === "silent") return "silent";
  if (envLevel === "verbose" || envLevel === "silly" || envLevel === "info") return "verbose";
  return defaultLevel;
}

/** Parse package names listed by `bun pm untrusted` output, including nested node_modules paths. */
export function parseUntrustedPackages(output: string): string[] {
  const names = new Set<string>();
  const lines = output.split(/\r?\n/u);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    // Handle both top-level and nested node_modules paths using the bounded `/node_modules/`
    // directory marker on a slash-prefixed token so scopes containing `node_modules` (e.g.
    // `@hab17-node_modules/leaf`) and scoped leaves named `node_modules` (`@scope/node_modules`)
    // both resolve to the exact leaf package name.
    const firstToken = line.split(/\s+/u, 1)[0]?.replaceAll("\\", "/") ?? "";
    const normalizedToken = `/${firstToken.replace(/^\/+/u, "")}`;
    const nmMarker = "/node_modules/";
    const lastNmIndex = normalizedToken.lastIndexOf(nmMarker);
    if (lastNmIndex !== -1) {
      const leafSegment = normalizedToken.slice(lastNmIndex + nmMarker.length);
      const leafMatch = /^((?:@[^/\s@]+\/)?[^/\s@]+)(?:@|$)/u.exec(leafSegment);
      if (leafMatch?.[1]) {
        names.add(leafMatch[1]);
        continue;
      }
    }
    const bareMatch = /^((?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*)@\S+/u.exec(line);
    if (bareMatch?.[1]) {
      names.add(bareMatch[1]);
    }
  }
  return [...names].sort();
}

function assertNoLeadingDashArgs(values: readonly string[], label: string): void {
  for (const value of values) {
    if (value.trim().startsWith("-")) {
      throw new Errors.CLIError(
        `Invalid ${label} "${value}": positional package arguments must not start with "-".`
      );
    }
  }
}

function assertSafeBunAddSpecifiers(values: readonly string[]): void {
  for (const value of values) {
    const reason = invalidBunAddSpecifierReason(value);
    if (reason !== undefined) {
      throw new Errors.CLIError(reason);
    }
  }
}

export class BunPackageManager {
  private readonly config: Interfaces.Config;
  private readonly logLevel: ExternalPluginLogLevel;

  constructor(options: {
    readonly config: Interfaces.Config;
    readonly logLevel?: ExternalPluginLogLevel;
  }) {
    this.config = options.config;
    this.logLevel = options.logLevel ?? "notice";
  }

  assertAvailable(): string {
    return resolveExactBunExecutable();
  }

  async add(
    specifiers: readonly string[],
    options: {
      readonly cwd: string;
      readonly force?: boolean;
      readonly noCache?: boolean;
      readonly logLevel?: ExternalPluginLogLevel;
    }
  ): Promise<BunCommandResult> {
    assertSafeBunAddSpecifiers(specifiers);
    const args = ["add", "--omit=dev"];
    if (options.force) args.push("--force");
    if (options.noCache) args.push("--no-cache");
    if (this.config.npmRegistry) args.push(`--registry=${this.config.npmRegistry}`);
    this.appendLogFlag(args, options.logLevel ?? this.logLevel);
    args.push("--", ...specifiers);
    return this.exec(args, { cwd: options.cwd, logLevel: options.logLevel ?? this.logLevel });
  }

  async remove(
    names: readonly string[],
    options: { readonly cwd: string; readonly logLevel?: ExternalPluginLogLevel }
  ): Promise<BunCommandResult> {
    assertNoLeadingDashArgs(names, "plugin name");
    const args = ["remove"];
    this.appendLogFlag(args, options.logLevel ?? this.logLevel);
    args.push("--", ...names);
    return this.exec(args, { cwd: options.cwd, logLevel: options.logLevel ?? this.logLevel });
  }

  async update(
    names: readonly string[],
    options: {
      readonly cwd: string;
      readonly noCache?: boolean;
      readonly logLevel?: ExternalPluginLogLevel;
    }
  ): Promise<BunCommandResult> {
    assertNoLeadingDashArgs(names, "plugin name");
    const args = ["update", "--omit=dev"];
    if (options.noCache) args.push("--no-cache");
    if (this.config.npmRegistry) args.push(`--registry=${this.config.npmRegistry}`);
    this.appendLogFlag(args, options.logLevel ?? this.logLevel);
    args.push("--", ...names);
    return this.exec(args, { cwd: options.cwd, logLevel: options.logLevel ?? this.logLevel });
  }

  async installFrozenNoSave(options: {
    readonly cwd: string;
    readonly logLevel?: ExternalPluginLogLevel;
  }): Promise<BunCommandResult> {
    const args = ["install", "--frozen-lockfile", "--no-save"];
    this.appendLogFlag(args, options.logLevel ?? this.logLevel);
    return this.exec(args, { cwd: options.cwd, logLevel: options.logLevel ?? this.logLevel });
  }

  async info(specifier: string, options: { readonly cwd: string }): Promise<BunCommandResult> {
    assertNoLeadingDashArgs([specifier], "plugin specifier");
    const args = ["info", "--json", "--no-cache"];
    if (this.config.npmRegistry) args.push(`--registry=${this.config.npmRegistry}`);
    args.push("--", specifier, "version");
    return this.exec(args, { cwd: options.cwd, logLevel: "silent" });
  }

  async listUntrusted(cwd: string): Promise<string[]> {
    const result = await this.exec(["pm", "untrusted"], { cwd, logLevel: "silent" });
    return parseUntrustedPackages(`${result.stdout}\n${result.stderr}`);
  }

  private appendLogFlag(args: string[], level: ExternalPluginLogLevel): void {
    if (level === "silent") args.push("--silent");
    else if (level === "verbose") args.push("--verbose");
  }

  private exec(args: readonly string[], options: BunExecOptions): Promise<BunCommandResult> {
    const bin = resolveExactBunExecutable();
    const level = options.logLevel ?? this.logLevel;
    if (level === "verbose") {
      ux.stderr(`${options.cwd}: ${bin} ${args.join(" ")}`);
    }
    return new Promise((resolve, reject) => {
      const child = spawn(bin, [...args], {
        cwd: options.cwd,
        env: { ...process.env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const stdout: string[] = [];
      const stderr: string[] = [];
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout.push(chunk);
        if (level === "verbose") process.stderr.write(chunk);
      });
      child.stderr.on("data", (chunk: string) => {
        stderr.push(chunk);
        if (level === "verbose") process.stderr.write(chunk);
      });
      child.on("error", (error) => {
        reject(new Errors.CLIError(error instanceof Error ? error.message : String(error)));
      });
      child.on("close", (code) => {
        const out = stdout.join("");
        const err = stderr.join("");
        if (code === 0) {
          resolve({ stdout: out, stderr: err });
          return;
        }
        const detail = (err || out).trim();
        reject(
          new Errors.CLIError(
            detail.length > 0
              ? `Bun exited with code ${code ?? 1}: ${detail}`
              : `Bun exited with code ${code ?? 1}.`
          )
        );
      });
    });
  }
}
