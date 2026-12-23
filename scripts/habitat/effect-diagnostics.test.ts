import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const compiler = join(root, "node_modules/.bin/effect-tsgo");
const version = "tsc@7.1.2";

test("the Effect project includes the platform source, fixtures and tests", () => {
  const declared = execFileSync(compiler, [version, "--showConfig", "-p", "tsconfig.json"], {
    cwd: root,
    encoding: "utf8",
  });
  const files: string[] = JSON.parse(declared).files;
  const selected = new Set(files.map((file) => resolve(root, file)));
  const eligible = globSync(["**/*.{ts,mts,cts,tsx}", ".claude/**/*.{ts,mts,cts,tsx}"], {
    cwd: root,
    exclude: ["**/node_modules/**", "**/dist/**", "**/coverage/**", "docs/_archive/**"],
  });
  expect(eligible.length).toBeGreaterThan(0);
  expect(eligible.filter((file) => !selected.has(resolve(root, file)))).toEqual([]);
}, 15000);

test("a discarded SDK Effect fails and returning it passes", () => {
  const scratch = join(root, ".nx");
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, "effect-check-"));
  try {
    const project = join(dir, "tsconfig.json");
    writeFileSync(
      project,
      JSON.stringify({
        extends: join(root, "tsconfig.json"),
        include: [],
        files: ["probe.ts"],
      })
    );
    function check(statement: string) {
      writeFileSync(
        join(dir, "probe.ts"),
        [
          'import type { TelemetryResource } from "@habitat-ai/sdk/telemetry";',
          "export function read(telemetry: TelemetryResource) {",
          "  " + statement,
          "}",
        ].join("\n")
      );
      return spawnSync(
        compiler,
        [version, "--checkers", "1", "--noEmit", "--pretty", "false", "-p", project],
        {
          cwd: root,
          encoding: "utf8",
        }
      );
    }
    const bad = check("telemetry.readDiagnostics();");
    const report = bad.stdout + bad.stderr;
    expect(bad.status, report).toBeGreaterThan(0);
    expect(report.match(/error TS\d+/g)).toEqual(["error TS377001"]);
    expect(report).toContain("probe.ts(3,3): error TS377001");
    const good = check("return telemetry.readDiagnostics();");
    expect(good.status, good.stdout + good.stderr).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
