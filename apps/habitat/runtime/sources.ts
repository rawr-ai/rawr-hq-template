import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { StartAppOptions } from "@habitat-ai/sdk/app";
import { workspaceCheckCaller } from "../src/nx/check-caller.js";

const require = createRequire(import.meta.url);

/** Deployment locators and caller input are explicit values, not a cached provider acquisition. */
export function runtimeSources(appRoot: string, workspaceRoot: string) {
  const timeoutInput = process.env.HABITAT_COMMAND_TIMEOUT_MS;
  const timeoutMs = timeoutInput === undefined ? 600_000 : Number(timeoutInput);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    throw new TypeError("HABITAT_COMMAND_TIMEOUT_MS must be an integer from 1 through 600000.");
  }
  return {
    appRoot,
    memory: {
      "habitat.catalog.scope": { workspaceRoot: resolve(workspaceRoot) },
      "habitat.catalog.config": {
        workspaceCheckCaller,
        policyPack: {
          name: "@habitat-ai/sdk",
          packageJsonPath: require.resolve("@habitat-ai/sdk/package.json"),
          manifestPath: require.resolve("@habitat-ai/sdk/habitat-pack.json"),
        },
      },
      "habitat.source-inventory": {},
      "habitat.telemetry": telemetryConfiguration(),
      "habitat.rule-evaluation": { ...gritInstallation(appRoot), args: [], timeoutMs },
    },
  } satisfies StartAppOptions["sources"];
}

// SHA-256 covers the executable inside each checksum-verified release archive.
// The native --version string (0.1.1) does not identify this particular build.
// Hash the extracted executables from the release below after verifying each
// vendor archive against its .sha256 file. The CLI's --version omits the build.
const gritRelease = "@getgrit/cli@0.1.0-alpha.1743007075";
const windowsGrit = {
  bytes: 79_118_336,
  sha256: "e499b6f926177d65aa50faac2870c293d006f67a47e43e685bab50755c105325",
};
const gritBinaries: Readonly<Record<string, { bytes: number; sha256: string }>> = {
  "darwin-arm64": {
    bytes: 84_376_600,
    sha256: "ce6f216eb60f5652f5f60156e411d136ce600cb29d9616e5e2018a38fdde0cb7",
  },
  "darwin-x64": {
    bytes: 86_356_552,
    sha256: "e414fda2048ad47da308054a9a6bd966b88a3d50a034fc94de8f0ebbfdef1d88",
  },
  "linux-arm64": {
    bytes: 90_722_160,
    sha256: "e22e4615884d53166db3c9fcdc5a37539fb415a72ed57118f75c96d6a4c8e431",
  },
  "linux-x64": {
    bytes: 91_353_056,
    sha256: "def5fae84626aa1002107ad51e2b9be42bb9320f1fe4818f8d53198a4f193c73",
  },
  // The pinned vendor package selects the x64 archive for both Windows targets.
  "win32-arm64": windowsGrit,
  "win32-x64": windowsGrit,
};

/** Resolves the same native executable and release pins for provider setup and Nx hashing. */
export function gritInstallation(appRoot: string) {
  const host = `${process.platform}-${process.arch}`;
  const supported = gritBinaries[host];
  const packageRoot = installedGritRoot();
  return {
    command: resolve(
      packageRoot ?? resolve(appRoot, "node_modules/@getgrit/cli"),
      "node_modules/.bin_real",
      process.platform === "win32" ? "grit.exe" : "grit"
    ),
    binary: {
      expected: packageRoot && supported ? supported : null,
      repair: supported
        ? `${packageRoot ? "" : "Grit package unavailable. "}Verify @getgrit/cli in trustedDependencies. Check Bun's install.ignoreScripts, ignore-scripts in .npmrc, the --ignore-scripts flag and NPM_CONFIG_IGNORE_SCRIPTS or npm_config_ignore_scripts. Reinstall ${gritRelease} for ${host} in a clean, connected checkout with scripts enabled. A frozen retry can skip an existing package.`
        : `No pinned ${gritRelease} binary for ${host}. Run Grit checks on a supported host.`,
    },
  };
}

// Defer installation failures to rule evaluation so structure checks still work.
function installedGritRoot(): string | undefined {
  try {
    return dirname(require.resolve("@getgrit/cli/package.json"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "MODULE_NOT_FOUND") {
      return undefined;
    }
    throw error;
  }
}

function telemetryConfiguration(): unknown {
  const raw = process.env.HABITAT_TELEMETRY;
  let value: unknown = { enabled: false };
  if (raw !== undefined) {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new TypeError("HABITAT_TELEMETRY must contain valid JSON.");
    }
  }
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    "processIdentity" in value
  ) {
    throw new TypeError(
      "HABITAT_TELEMETRY must be a provider configuration without processIdentity."
    );
  }
  // The provider validates its own configuration; deployment identity belongs to the app.
  return {
    ...value,
    processIdentity: {
      serviceName: "habitat",
      processRole: "cli",
      deploymentEnvironment: "local",
      processInstanceId: randomUUID(),
    },
  };
}
