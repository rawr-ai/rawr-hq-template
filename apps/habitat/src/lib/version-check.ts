import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { HabitatCommand } from "../command.js";
import { writeJsonResult } from "./output.js";

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

const EXACT_SEMVER_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export type LatestVersionQueryResult =
  | Readonly<{ ok: true; version: string }>
  | Readonly<{ ok: false; reason: string }>;

export type VersionCheckReport =
  | Readonly<{
      status: "available";
      packageName: string;
      installed: string;
      latest: string;
      updateCommand: string;
    }>
  | Readonly<{
      status: "current";
      packageName: string;
      installed: string;
      latest: string;
    }>
  | Readonly<{
      status: "prerelease";
      packageName: string;
      installed: string;
      latest: null;
      latestTag: string;
    }>
  | Readonly<{
      status: "offline";
      packageName: string;
      installed: string;
      latest: null;
      reason: string;
    }>;

export type CheckVersionOptions = Readonly<{
  appRoot: string;
  bunExecutable?: string;
  env?: NodeJS.ProcessEnv;
  installedVersion: string;
  packageName: string;
  queryLatest?: (input: {
    readonly appRoot: string;
    readonly packageName: string;
  }) => Promise<LatestVersionQueryResult>;
  timeoutMs?: number;
}>;

/** Returns the sole supported Bun global update command for packageName. */
export function globalUpdateCommand(packageName: string): string {
  return `bun add --global ${packageName}@latest`;
}

/** Validates strict SemVer and returns its precedence portion without +build metadata. */
export function semverPrecedence(version: string): string | undefined {
  const trimmed = version.trim();
  if (!EXACT_SEMVER_PATTERN.test(trimmed)) return undefined;
  return trimmed.split("+", 1)[0];
}

/** Returns true only when candidate is a stable SemVer strictly newer than installed. */
export function isNewerStableRelease(installed: string, candidate: string): boolean {
  const currentBase = semverPrecedence(installed);
  const candidateBase = semverPrecedence(candidate);
  if (currentBase === undefined || candidateBase === undefined) return false;
  if (candidateBase.includes("-")) return false;
  return comparePrecedence(candidateBase, currentBase) > 0;
}

/** Queries the configured registry's `latest` dist-tag via Bun from appRoot. */
export async function queryLatestVersionWithBun(input: {
  readonly appRoot: string;
  readonly bunExecutable?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly packageName: string;
  readonly timeoutMs?: number;
}): Promise<LatestVersionQueryResult> {
  const executable = input.bunExecutable ?? (typeof Bun !== "undefined" ? process.execPath : "bun");
  try {
    const { stdout } = await execFileAsync(
      executable,
      ["info", `${input.packageName}@latest`, "version", "--json", "--no-cache"],
      {
        cwd: input.appRoot,
        encoding: "utf8",
        env: input.env ?? process.env,
        maxBuffer: MAX_OUTPUT_BYTES,
        timeout: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      }
    );
    const parsed: unknown = JSON.parse(stdout.trim());
    if (typeof parsed !== "string" || semverPrecedence(parsed) === undefined) {
      return { ok: false, reason: "Registry returned an invalid version string." };
    }
    return { ok: true, version: parsed.trim() };
  } catch (error) {
    const detail =
      error instanceof Error && "stderr" in error && typeof error.stderr === "string"
        ? error.stderr.trim() || error.message
        : error instanceof Error
          ? error.message
          : "Registry query failed.";
    return { ok: false, reason: detail };
  }
}

/** Runs one deterministic, read-only version comparison against the registry's latest tag. */
export async function checkInstalledVersion(
  options: CheckVersionOptions
): Promise<VersionCheckReport> {
  const installed = options.installedVersion.trim();
  const query = options.queryLatest ?? ((req) => queryLatestVersionWithBun({ ...options, ...req }));
  const queried = await query({ appRoot: options.appRoot, packageName: options.packageName });
  if (!queried.ok) {
    return {
      status: "offline",
      packageName: options.packageName,
      installed,
      latest: null,
      reason: queried.reason,
    };
  }

  const latestBase = semverPrecedence(queried.version);
  if (latestBase === undefined) {
    return {
      status: "offline",
      packageName: options.packageName,
      installed,
      latest: null,
      reason: "Registry returned an invalid version string.",
    };
  }
  if (latestBase.includes("-")) {
    return {
      status: "prerelease",
      packageName: options.packageName,
      installed,
      latest: null,
      latestTag: queried.version,
    };
  }
  if (isNewerStableRelease(installed, queried.version)) {
    return {
      status: "available",
      packageName: options.packageName,
      installed,
      latest: queried.version,
      updateCommand: globalUpdateCommand(options.packageName),
    };
  }
  return {
    status: "current",
    packageName: options.packageName,
    installed,
    latest: queried.version,
  };
}

/** Formats one deterministic human-readable version check report. */
export function formatVersionCheckReport(report: VersionCheckReport): string {
  switch (report.status) {
    case "available":
      return [
        `Installed: ${report.packageName}@${report.installed}`,
        `Latest stable: ${report.packageName}@${report.latest}`,
        `Update available. To update, run: ${report.updateCommand}`,
      ].join("\n");
    case "current":
      return [
        `Installed: ${report.packageName}@${report.installed}`,
        `Latest stable: ${report.packageName}@${report.latest}`,
        "Habitat CLI is up to date.",
      ].join("\n");
    case "prerelease":
      return [
        `Installed: ${report.packageName}@${report.installed}`,
        `Latest tag: ${report.packageName}@${report.latestTag} (prerelease; stable update offer skipped)`,
      ].join("\n");
    case "offline":
      return [
        `Installed: ${report.packageName}@${report.installed}`,
        "Latest stable: unavailable (could not query the package registry)",
      ].join("\n");
  }
}

/** App-native Oclif command for explicit on-demand release checks without SDK startup. */
export class VersionCheckCommand extends HabitatCommand {
  static override id = "version:check";
  static override description = "Check whether a newer stable Habitat CLI release is available";
  static override flags = {
    ...HabitatCommand.baseFlags,
  } as const;

  async run(): Promise<VersionCheckReport> {
    const { flags } = await this.parse(VersionCheckCommand);
    const report = await checkInstalledVersion({
      appRoot: this.config.root,
      installedVersion: this.config.version,
      packageName: this.config.name,
    });
    if (flags.json || process.env.HABITAT_CONTENT_TYPE?.trim().toLowerCase() === "json") {
      await writeJsonResult(report);
    } else {
      this.log(formatVersionCheckReport(report));
    }
    if (report.status === "offline") {
      this.exit(1);
    }
    return report;
  }
}

function comparePrecedence(left: string, right: string): number {
  if (typeof Bun !== "undefined" && typeof Bun.semver?.order === "function") {
    return Bun.semver.order(left, right);
  }
  const [lCore, lPre] = left.split("-", 2);
  const [rCore, rPre] = right.split("-", 2);
  const lParts = (lCore ?? "").split(".").map(Number);
  const rParts = (rCore ?? "").split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const diff = (lParts[index] ?? 0) - (rParts[index] ?? 0);
    if (diff !== 0) return diff;
  }
  if (lPre === undefined && rPre !== undefined) return 1;
  if (lPre !== undefined && rPre === undefined) return -1;
  return 0;
}
