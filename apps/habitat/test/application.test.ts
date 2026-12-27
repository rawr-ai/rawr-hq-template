import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

import type { CreateNodesResultArray } from "@nx/devkit";
import { describe, expect, it, type TestContext } from "vitest";
import { declareFixtureSources } from "./support/repository-sources.js";

// Oclif dynamically loads native modules, so its caller must share that loader, not Vitest's VM.
const { createNodes } = createRequire(import.meta.url)(
  "../dist/nx-plugin.js"
) as typeof import("../dist/nx-plugin");

type RuleFixture = Readonly<{
  id: string;
  outcome?: "fail" | "pass";
  runner: "grit" | "structure";
}>;

type WorkspaceFixture = Readonly<{
  configFiles: readonly string[];
  root: string;
}>;

type SourceCliResult = Readonly<{
  exitCode: number;
  stderr: string;
  stdout: string;
}>;

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceEntrypoint = fileURLToPath(new URL("../src/index.ts", import.meta.url));

async function createFixtureRoot({ onTestFinished }: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "habitat-app-test-"));
  // Vitest unwinds finish hooks in reverse order. Later child processes close first.
  onTestFinished(async () => {
    const basename = path.basename(root);
    if (path.dirname(root) !== tmpdir() || !basename.startsWith("habitat-app-test-")) {
      throw new Error(`Refusing to remove unexpected test fixture: ${root}`);
    }
    const stats = await lstat(root);
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error(`Refusing to remove non-directory test fixture: ${root}`);
    }
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

describe("Habitat app composition", () => {
  it("keeps source Oclif and native Nx bound to the same workspace semantics", async (ctx) => {
    const alpha = await makeWorkspace(ctx, {
      instanceId: "alpha-package",
      ownerProject: "@rawr/alpha",
      projectPath: "packages/alpha",
      rules: [
        { id: "alpha_structure", runner: "structure" },
        { id: "beta_grit", runner: "grit" },
      ],
    });
    const bravo = await makeWorkspace(ctx, {
      instanceId: "bravo-package",
      ownerProject: "@rawr/bravo",
      projectPath: "packages/bravo",
      rules: [{ id: "bravo_structure", runner: "structure" }],
    });

    const alphaResolve = await runSourceCli(ctx, alpha.root, ["resolve"]);
    const bravoResolve = await runSourceCli(ctx, bravo.root, ["resolve"]);
    expect(alphaResolve).toMatchObject({ exitCode: 0, stderr: "" });
    expect(bravoResolve).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(alphaResolve.stdout)).toMatchObject({
      _tag: "Resolved",
      catalog: {
        instances: [{ id: "alpha-package", ownerProject: "@rawr/alpha" }],
        applications: [
          { instanceId: "alpha-package", ruleId: "alpha_structure" },
          { instanceId: "alpha-package", ruleId: "beta_grit" },
        ],
      },
    });
    expect(JSON.parse(bravoResolve.stdout)).toMatchObject({
      _tag: "Resolved",
      catalog: {
        instances: [{ id: "bravo-package", ownerProject: "@rawr/bravo" }],
        applications: [{ instanceId: "bravo-package", ruleId: "bravo_structure" }],
      },
    });

    const firstAlpha = await projectWorkspace(alpha, [...alpha.configFiles].reverse());
    const projectedBravo = await projectWorkspace(bravo, bravo.configFiles);
    const secondAlpha = await projectWorkspace(alpha, alpha.configFiles);

    expect(firstAlpha).toEqual(secondAlpha);
    expect(firstAlpha).not.toEqual(projectedBravo);

    const alphaProjects = projectMap(firstAlpha);
    const bravoProjects = projectMap(projectedBravo);
    expect(Object.keys(alphaProjects)).toEqual(["packages/alpha"]);
    expect(Object.keys(bravoProjects)).toEqual(["packages/bravo"]);
    expect(Object.keys(alphaProjects["packages/alpha"]?.targets ?? {})).toEqual([
      "check:policy",
      "habitat:application:alpha-package:alpha_structure",
      "habitat:application:alpha-package:beta_grit",
    ]);
    expect(Object.keys(bravoProjects["packages/bravo"]?.targets ?? {})).toEqual([
      "check:policy",
      "habitat:application:bravo-package:bravo_structure",
    ]);
    expect(
      alphaProjects["packages/alpha"]?.targets?.[
        "habitat:application:alpha-package:alpha_structure"
      ]?.inputs
    ).toContainEqual({ env: "HABITAT_COMMAND_TIMEOUT_MS" });
  }, 45_000);

  it("runs both app-selected production providers through native Oclif", async (ctx) => {
    const fixture = await makeWorkspace(ctx, {
      instanceId: "mixed-package",
      ownerProject: "@rawr/mixed",
      projectPath: "tools/mixed",
      rules: [
        { id: "alpha_structure", runner: "structure" },
        { id: "beta_grit", runner: "grit" },
      ],
    });

    await mkdir(path.join(fixture.root, "scripts/habitat"), { recursive: true });
    await writeFile(
      path.join(fixture.root, ".habitat/index.json"),
      JSON.stringify({
        schemaVersion: 2,
        ownerRoots: { habitat: "scripts/habitat" },
      })
    );
    await declareFixtureSources(fixture.root, "tools/mixed", ["allowed.ts", "habitat.toml"]);
    const checked = await runSourceCli(ctx, fixture.root, ["check"]);
    expect(checked, checked.stderr || checked.stdout).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(checked.stdout)).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [
        {
          instanceId: "mixed-package",
          ruleId: "alpha_structure",
          runner: "habitat",
          status: "pass",
          disposition: { kind: "evaluated" },
        },
        {
          instanceId: "mixed-package",
          ruleId: "beta_grit",
          runner: "grit",
          status: "pass",
          disposition: { kind: "evaluated" },
          findings: [],
        },
        { ruleId: "fixture_sources", status: "pass" },
      ],
    });
  }, 60_000);

  it("separates catalog discovery from checking a reserved project location", async (ctx) => {
    const { root } = await makeWorkspace(ctx, {
      instanceId: "misplaced-package",
      ownerProject: "@rawr/misplaced",
      projectPath: "packages/misplaced",
      rules: [{ id: "alpha_structure", runner: "structure" }],
    });
    const discovery = await runSourceCli(ctx, root, ["resolve"]);
    expect(discovery.exitCode).toBe(0);
    expect(JSON.parse(discovery.stdout)).not.toHaveProperty("placementIssues");
    const plain = await runSourceCli(ctx, root, ["resolve", "--placement"]);
    expect(plain.exitCode).toBe(1);
    expect(plain.stdout).toMatch(
      /^packages\/misplaced \[authority-project-placement\] .*package blueprint from the SDK.*\n$/u
    );
    const verified = await runSourceCli(ctx, root, ["resolve", "--placement", "--json"]);
    expect(verified.exitCode).toBe(1);
    expect(JSON.parse(verified.stdout)).toMatchObject({
      _tag: "Resolved",
      catalog: { instances: [{ id: "misplaced-package" }] },
      placementIssues: [
        {
          path: "packages/misplaced",
          code: "authority-project-placement",
          message: expect.stringContaining("package blueprint from the SDK"),
        },
      ],
    });
  }, 30_000);

  it("reports a rejected catalog instead of a clean placement result", async (ctx) => {
    const { root } = await makeEmptyWorkspace(ctx);
    await writeFile(path.join(root, "habitat.toml"), "invalid = [");
    const plain = await runSourceCli(ctx, root, ["resolve", "--placement"]);
    expect(plain.exitCode).toBe(1);
    expect(plain.stdout).toContain("habitat.toml [");
    expect(plain.stdout).not.toContain("No placement issues found.");
  }, 15_000);

  it("prints a complete JSON result larger than Bun's 64 KiB stdout buffer", async (ctx) => {
    const finalRuleId = "zz_final_output_sentinel";
    const rules: RuleFixture[] = [
      ...Array.from({ length: 128 }, (_, index) => ({
        id: `large_output_${index.toString().padStart(3, "0")}`,
        runner: "structure" as const,
      })),
      { id: finalRuleId, runner: "structure" },
    ];
    const fixture = await makeWorkspace(ctx, {
      instanceId: "large-output-package",
      ownerProject: "@rawr/large-output",
      projectPath: "packages/large-output",
      rules,
    });

    const result = await runSourceCli(ctx, fixture.root, ["resolve"]);

    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.byteLength(result.stdout, "utf8")).toBeGreaterThan(65_536);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.catalog.applications).toHaveLength(rules.length);
    expect(parsed.catalog.applications.at(-1)?.ruleId).toBe(finalRuleId);
  }, 20_000);

  it("prints a complete large hook failure before exiting nonzero", async (ctx) => {
    const finalRuleId = "zz_final_hook_sentinel";
    const rules: RuleFixture[] = [
      ...Array.from({ length: 128 }, (_, index) => ({
        id: `failing_output_${index.toString().padStart(3, "0")}`,
        outcome: "fail" as const,
        runner: "structure" as const,
      })),
      { id: finalRuleId, outcome: "fail", runner: "structure" },
    ];
    const fixture = await makeWorkspace(ctx, {
      instanceId: "large-hook-failure-package",
      ownerProject: "@rawr/large-hook-failure",
      projectPath: "packages/large-hook-failure",
      rules,
    });

    const result = await runSourceCli(ctx, fixture.root, ["hook", "agent-stop"]);

    expect(result).toMatchObject({ exitCode: 1, stderr: "" });
    expect(Buffer.byteLength(result.stdout, "utf8")).toBeGreaterThan(65_536);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.applications).toHaveLength(rules.length);
    expect(parsed.applications.at(-1)).toMatchObject({
      ruleId: finalRuleId,
      status: "fail",
    });
  }, 20_000);

  it("keeps help independent of process configuration", async (ctx) => {
    const fixture = await makeEmptyWorkspace(ctx);
    const result = await runSourceCli(ctx, fixture.root, ["--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("USAGE");
  }, 20_000);

  describe.each(["0", "1.5", "600001"])("HABITAT_COMMAND_TIMEOUT_MS=%s", (timeout) => {
    it("keeps native help independent of invalid process configuration", async (ctx) => {
      const help = await runSourceCli(ctx, appRoot, ["--help"], timeout);
      expect(help.exitCode).toBe(0);
      expect(help.stdout).toContain("USAGE");
    }, 20_000);

    it("refuses invalid process configuration after native resolve admission", async (ctx) => {
      const result = await runSourceCli(ctx, appRoot, ["resolve"], timeout);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.replace(/\s+/gu, " ")).toContain(
        "HABITAT_COMMAND_TIMEOUT_MS must be an integer from 1 through 600000."
      );
    }, 20_000);
  });
});

async function makeEmptyWorkspace(ctx: TestContext): Promise<WorkspaceFixture> {
  const root = await createFixtureRoot(ctx);
  const files = {
    "package.json": `${JSON.stringify({ name: "habitat-empty-fixture", private: true }, null, 2)}\n`,
  };
  for (const [relativePath, contents] of Object.entries(files)) {
    const absolutePath = path.join(root, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents);
  }
  return { configFiles: [], root };
}

async function makeWorkspace(
  ctx: TestContext,
  input: {
    readonly instanceId: string;
    readonly ownerProject: string;
    readonly projectPath: string;
    readonly rules: readonly RuleFixture[];
  }
): Promise<WorkspaceFixture> {
  const root = await createFixtureRoot(ctx);
  const blueprintPath = ".habitat/blueprints/fixture-package/blueprint.toml";
  const manifestPath = `${input.projectPath}/habitat.toml`;
  const files: Record<string, string> = {
    "package.json": `${JSON.stringify({ name: "habitat-app-fixture", private: true }, null, 2)}\n`,
    [blueprintPath]: blueprintToml(input.rules),
    [manifestPath]: instanceToml(input),
    [`${input.projectPath}/allowed.ts`]: "allowed();\n",
  };

  for (const rule of input.rules) {
    const blueprintRoot = ".habitat/blueprints/fixture-package";
    files[`${blueprintRoot}/${rule.id}.${rule.runner === "grit" ? "md" : "structure.toml"}`] =
      rule.runner === "grit"
        ? `# ${rule.id}\n\n\`\`\`grit\nlanguage js(typescript)\n\`forbidden()\`\n\`\`\`\n`
        : rule.outcome === "fail"
          ? failingStructureToml()
          : passingStructureToml();
  }

  for (const [relativePath, contents] of Object.entries(files)) {
    const absolutePath = path.join(root, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents);
  }
  execFileSync("git", ["init", "--quiet"], { cwd: root, stdio: "ignore" });

  return {
    configFiles: [blueprintPath, manifestPath],
    root,
  };
}

function blueprintToml(rules: readonly RuleFixture[]): string {
  const ruleDocuments = rules
    .map((rule) => {
      const runner =
        rule.runner === "structure"
          ? `[rules.runner]\nname = "habitat"\nmode = "structure"\nstructure = "${rule.id}.structure.toml"`
          : `[rules.runner]\nname = "grit"\npattern = "${rule.id}.md"\npatternName = "${rule.id}"\n\n[rules.runner.acquisition]\nkind = "check"\nrootRoles = ["project"]\nselections = []`;
      return `[[rules]]\nid = "${rule.id}"\nlane = "enforced"\nmessage = "${rule.id} found a violation."\nremediate = "Fix ${rule.id}."\n\n${runner}`;
    })
    .join("\n\n");

  return `schemaVersion = 1\nid = "fixture-package"\nversion = 1\n\n${ruleDocuments}\n\n[instance]\nmanifest = "habitat.toml"\nanchorRoot = "project"\nselections = []\n\n[[instance.roots]]\nid = "project"\nrequired = true\nkind = "directory"\n`;
}

function instanceToml(input: {
  readonly instanceId: string;
  readonly ownerProject: string;
  readonly projectPath: string;
}): string {
  return `schemaVersion = 1\nid = "${input.instanceId}"\nownerProject = "${input.ownerProject}"\nblueprint = "fixture-package"\nblueprintVersion = 1\n\n[roots]\nproject = "${input.projectPath}"\n\n[selections]\n`;
}

function passingStructureToml(): string {
  return `schemaVersion = 2\n\n[[scopes]]\nname = "project"\nrootRole = "project"\nrelativePath = "."\nkind = "directory"\nmode = "open"\n`;
}

function failingStructureToml(): string {
  return `schemaVersion = 2\n\n[[scopes]]\nname = "project"\nrootRole = "project"\nrelativePath = "."\nkind = "directory"\nmode = "open"\nrequired = ["missing-output-sentinel.txt"]\n`;
}

async function runSourceCli(
  { signal, onTestFinished }: TestContext,
  workspaceRoot: string,
  args: readonly string[],
  timeout?: string
): Promise<SourceCliResult> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.FORCE_COLOR;
  delete env.HABITAT_COMMAND_TIMEOUT_MS;
  env.NO_COLOR = "1";
  if (timeout !== undefined) env.HABITAT_COMMAND_TIMEOUT_MS = timeout;

  signal.throwIfAborted();
  const child = spawn("bun", [sourceEntrypoint, ...args], {
    cwd: workspaceRoot,
    env,
    signal,
    killSignal: "SIGKILL",
  });
  // Node reports an abort before close. The finish hook must still join the child.
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  onTestFinished(() => closed);
  const [[exitCode], stdout, stderr] = await Promise.all([
    once(child, "close"),
    text(child.stdout),
    text(child.stderr),
  ]);
  return { exitCode: exitCode ?? 1, stdout, stderr };
}

async function projectWorkspace(
  fixture: WorkspaceFixture,
  configFiles: readonly string[]
): Promise<CreateNodesResultArray> {
  return createNodes[1](configFiles, undefined, {
    workspaceRoot: fixture.root,
    nxJsonConfiguration: {},
  });
}

function projectMap(result: CreateNodesResultArray) {
  return Object.fromEntries(
    result.flatMap(([, projected]) => Object.entries(projected.projects ?? {}))
  );
}
