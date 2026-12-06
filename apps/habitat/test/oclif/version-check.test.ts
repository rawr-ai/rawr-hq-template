import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("compares version projections with the CLI's Bun SemVer implementation", () => {
  const packageName = "@habitat-ai/cli";
  const cases = [
    ["0.9.0", "0.10.0"],
    ["0.9.0-rc.1", "0.9.0"],
    ["0.9.0+build-1", "0.9.0+build-2"],
    ["0.9.0", "0.8.1"],
    ["0.9.0", "0.10.0-rc.1"],
    ["0.9.0", { version: "0.9.0" }],
    ["0.9.0", "0.9.0-01"],
    ["0.9.0", "0.9.0\n"],
    ["unknown", "0.9.0"],
  ];
  const moduleUrl = new URL("../../src/lib/version-check.ts", import.meta.url).href;
  const script = `
    import { compareLatestVersion, globalCliInstallArgs, versionMessage } from ${JSON.stringify(moduleUrl)};
    const reports = ${JSON.stringify(cases)}.map(([installed, latest]) =>
      compareLatestVersion({ packageName: ${JSON.stringify(packageName)}, installed }, latest)
    );
    console.log(JSON.stringify({
      installArgs: globalCliInstallArgs("${packageName}@latest"),
      reports,
      availableMessage: versionMessage(reports[0]),
    }));
  `;
  const output = execFileSync("bun", ["--no-install", "-e", script], {
    encoding: "utf8",
    timeout: 10_000,
  });

  const updateCommand = "bun add --global @habitat-ai/cli@latest --no-cache";
  const invalidLatest = {
    status: "unavailable",
    latest: null,
    reason: "The registry returned an invalid version.",
  };
  const parsed = JSON.parse(output) as {
    readonly availableMessage: string;
    readonly installArgs: readonly string[];
    readonly reports: readonly unknown[];
  };
  expect(parsed.installArgs).toEqual(["add", "--global", "@habitat-ai/cli@latest", "--no-cache"]);
  expect(["bun", ...parsed.installArgs].join(" ")).toBe(updateCommand);
  expect(parsed.reports).toEqual(
    [
      { status: "available", latest: "0.10.0", updateCommand },
      { status: "available", latest: "0.9.0", updateCommand },
      { status: "current", latest: "0.9.0+build-2" },
      { status: "ahead", latest: "0.8.1" },
      { status: "prerelease", latest: null, latestTag: "0.10.0-rc.1" },
      invalidLatest,
      invalidLatest,
      invalidLatest,
      { status: "unavailable", latest: null, reason: "The installed version is invalid." },
    ].map((report, index) => ({ packageName, installed: cases[index]?.[0], ...report }))
  );
  expect(parsed.availableMessage).toBe(
    [
      "Installed: @habitat-ai/cli@0.9.0",
      "Latest stable: @habitat-ai/cli@0.10.0",
      `Update available. Update the global CLI with: ${updateCommand}`,
    ].join("\n")
  );
});
