import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { HabitatCommand } from "../command.js";
import { writeJsonResult } from "./output.js";

const execFileAsync = promisify(execFile);
const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

type InstalledPackage = Readonly<{ packageName: string; installed: string }>;
type VersionReport = InstalledPackage &
  (
    | { status: "available"; latest: string; updateCommand: string }
    | { status: "current" | "ahead"; latest: string }
    | { status: "prerelease"; latest: null; latestTag: string }
    | { status: "unavailable"; latest: null; reason: string }
  );

function precedence(version: string): string | undefined {
  const match = VERSION_PATTERN.exec(version);
  if (
    match?.[0] !== version ||
    !match.slice(1, 4).every((part) => Number.isSafeInteger(Number(part))) ||
    match[4]?.split(".").some((part) => /^0\d+$/u.test(part))
  ) {
    return undefined;
  }
  // Bun 1.3.14 includes build metadata in its ordering. SemVer precedence excludes it.
  return version.replace(/\+.*/u, "");
}

function unavailable(pkg: InstalledPackage, reason: string): VersionReport {
  return { ...pkg, status: "unavailable", latest: null, reason };
}

/** Returns the canonical Bun argv that installs or updates the global CLI package. */
export function globalCliInstallArgs(specifier: string): readonly string[] {
  return ["add", "--global", specifier, "--no-cache"];
}

/** Interprets Bun's JSON version projection against the installed package. */
export function compareLatestVersion(pkg: InstalledPackage, latest: unknown): VersionReport {
  const installed = precedence(pkg.installed);
  if (installed === undefined) return unavailable(pkg, "The installed version is invalid.");
  const published = typeof latest === "string" ? precedence(latest) : undefined;
  if (typeof latest !== "string" || published === undefined) {
    return unavailable(pkg, "The registry returned an invalid version.");
  }
  if (published.includes("-")) {
    return { ...pkg, status: "prerelease", latest: null, latestTag: latest };
  }

  const order = Bun.semver.order(installed, published);
  if (order >= 0) return { ...pkg, status: order === 0 ? "current" : "ahead", latest };
  return {
    ...pkg,
    status: "available",
    latest,
    updateCommand: ["bun", ...globalCliInstallArgs(`${pkg.packageName}@latest`)].join(" "),
  };
}

async function checkVersion(pkg: InstalledPackage, appRoot: string): Promise<VersionReport> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(
      process.execPath,
      ["info", `${pkg.packageName}@latest`, "version", "--json", "--no-cache"],
      { cwd: appRoot, encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024 }
    ));
  } catch {
    return unavailable(pkg, "Could not query the package registry with Bun.");
  }

  try {
    const latest: unknown = JSON.parse(stdout);
    return compareLatestVersion(pkg, latest);
  } catch {
    return unavailable(pkg, "The registry returned invalid version information.");
  }
}

/** Formats a human-readable summary for `habitat version check`. */
export function versionMessage(report: VersionReport): string {
  const installed = `Installed: ${report.packageName}@${report.installed}`;
  if (report.status === "unavailable") {
    return `${installed}\nLatest stable: unavailable. ${report.reason}`;
  }
  if (report.status === "prerelease") {
    return `${installed}\nLatest tag: ${report.packageName}@${report.latestTag} (prerelease)`;
  }

  const latest = `Latest stable: ${report.packageName}@${report.latest}`;
  const message =
    report.status === "available"
      ? `Update available. Update the global CLI with: ${report.updateCommand}`
      : report.status === "ahead"
        ? "The installed Habitat CLI is newer than the latest stable release."
        : "Habitat CLI is up to date.";
  return [installed, latest, message].join("\n");
}

/** Checks the installed release through Bun without starting the managed Habitat runtime. */
export class VersionCheckCommand extends HabitatCommand {
  static override id = "version:check";
  static override description = "Check whether a newer stable Habitat CLI release is available";
  static override flags = HabitatCommand.baseFlags;

  async run(): Promise<VersionReport> {
    const { flags } = await this.parse(VersionCheckCommand);
    const report = await checkVersion(
      { packageName: this.config.name, installed: this.config.version },
      this.config.root
    );
    if (flags.json || this.config.scopedEnvVar("CONTENT_TYPE")?.trim().toLowerCase() === "json") {
      await writeJsonResult(report);
    } else {
      this.log(versionMessage(report));
    }
    if (report.status === "unavailable") this.exit(1);
    return report;
  }
}
