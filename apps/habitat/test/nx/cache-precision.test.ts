import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { BunLockFile } from "bun";
import { describe, expect, it, type TestContext } from "vitest";

import { runCommand } from "../support/run-command";

type Invocation = Readonly<{
  target: string;
  args: readonly string[];
  cwd: string;
}>;

type ProfileEvent = { ph: "M" } | { ph: "X"; name: string; args: { status: string } };

type NxFixture = Readonly<{
  signal: AbortSignal;
  invocationLog: string;
  root: string;
}>;

const FIXTURE_PREFIX = "habitat-nx-cache-";
const temporaryParent = await realpath(tmpdir());
const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const nxCli = path.join(repositoryRoot, "node_modules/nx/dist/bin/nx.js");
const habitatNxPlugin = path.join(repositoryRoot, "apps/habitat/dist/nx-plugin.js");
const NATIVE_NX_COMMAND_TIMEOUT_MS = 15_000;
const HABITAT_CLI_VERSION_RANGE = "^0.5.0";
const { version: nxVersion }: { version: string } = createRequire(import.meta.url)(
  "nx/package.json"
);
const dependencies = { "@habitat-ai/cli": HABITAT_CLI_VERSION_RANGE, nx: nxVersion };
const sdkPatch = "patches/sdk.patch";
const patchedDependencies = { "@habitat-ai/sdk@0.5.1": sdkPatch };
const focusedTargets = ["habitat:rule:rule-a", "habitat:rule:rule-b"] as const;
const allTargets = [...focusedTargets, "check:policy"] as const;
const subjectProbe = "node_modules/@habitat-ai/cli/dist/subject-input.js";
const subjectEntry = path.join(repositoryRoot, "apps/habitat/dist/subject-input.js");
const realProbe = `await import(${JSON.stringify(subjectEntry)});\n`;
const observationLog = "node_modules/observations.jsonl";

function withRoot(
  { signal, onTestFinished }: TestContext,
  use: (root: string) => Promise<void>
): Promise<void> {
  let root: string | undefined;
  const work = mkdtemp(path.join(temporaryParent, FIXTURE_PREFIX)).then((directory) => {
    root = directory;
    signal.throwIfAborted();
    return use(directory);
  });
  // Vitest can time out before the body settles. Join setup, writes and child close
  // before removal. Return the original promise so Vitest still sees any failure.
  onTestFinished(async () => {
    await Promise.allSettled([work]);
    if (root) await removeFixture(root);
  });
  return work;
}

function cacheTest(
  name: string,
  exercise: (fixture: NxFixture) => Promise<void>,
  options?: { skip: boolean }
) {
  it(name, { timeout: 60_000, ...options }, (context) =>
    withRoot(context, async (root) => {
      const fixture = await createFixture(root, context.signal);
      context.signal.throwIfAborted();
      await exercise(fixture);
    })
  );
}

describe("Habitat native Nx cache precision", () => {
  const resource = "@habitat-ai/resource-native-agent-provider";
  it.for([
    `${resource}:build`,
    `${resource}:typecheck`,
    `${resource}:test`,
    "@habitat-ai/cli:build",
    "@habitat-ai/cli:manifest",
  ])(
    "tracks the nested Claude implementation in %s",
    { timeout: NATIVE_NX_COMMAND_TIMEOUT_MS },
    (target, context) =>
      withRoot(context, async (root) => {
        // Nx exits immediately after printing JSON. A pipe can lose the tail of large input lists.
        const output = path.join(root, "inputs.json");
        await using handle = await open(output, "wx");
        const result = await runCommand(
          process.execPath,
          [nxCli, "show", "target", "inputs", target, "--json"],
          {
            cwd: repositoryRoot,
            env: {
              ...process.env,
              NX_DAEMON: "false",
              NX_ISOLATE_PLUGINS: "false",
              NX_PROFILE: undefined,
            },
            signal: context.signal,
            stdoutFd: handle.fd,
            timeoutMs: NATIVE_NX_COMMAND_TIMEOUT_MS,
          }
        );
        const stdout = await readFile(output, "utf8");
        expect(result.exitCode, result.stderr || stdout).toBe(0);
        const { files }: { files: string[] } = JSON.parse(stdout);
        const claude = "resources/native-agent-provider/providers/claude-effect-platform-node";
        expect(files).toContain(`${claude}/marketplace-ref.ts`);
        expect(files).not.toContain(`${claude}/test/provider.test.ts`);
        if (target.startsWith(resource)) {
          expect(files).not.toContain(
            "resources/child-process/providers/effect-platform-node/index.ts"
          );
        }
      })
  );

  cacheTest("observes only the direct rule and skips unrelated tasks", async (fixture) => {
    const log = path.join(fixture.root, observationLog);
    expectCalls(await runNx(fixture, "test:outside"), ["sentinel"], fixture.root);
    await expect(lstat(log)).rejects.toMatchObject({ code: "ENOENT" });
    expectCalls(await runNx(fixture, focusedTargets[0]), ["check --rule rule-a"], fixture.root);
    expect(JSON.parse(await readFile(log, "utf8"))).toEqual({
      grit: true,
      selectors: [{ rule: "rule-a" }],
    });
    expectCalls(
      await runNx(fixture, allTargets),
      ["check --owner fixture", "check --rule rule-b"],
      fixture.root
    );
  });

  cacheTest("batches reads and retries only missing rules on partial replies", async (fixture) => {
    const { root } = fixture;
    const log = path.join(root, observationLog);
    const graph = await runCommand(
      process.execPath,
      [
        nxCli,
        "run-many",
        "--projects=fixture",
        `--targets=${allTargets.join(",")}`,
        "--graph=stdout",
      ],
      {
        cwd: root,
        signal: fixture.signal,
        env: nativeNxEnvironment(fixture),
        timeoutMs: NATIVE_NX_COMMAND_TIMEOUT_MS,
      }
    );
    expect(graph.exitCode, graph.stderr).toBe(0);
    expect(Object.keys(JSON.parse(graph.stdout).tasks.tasks).sort()).toEqual(
      allTargets.map((target) => `fixture:${target}`).sort()
    );
    await expect(lstat(log)).rejects.toMatchObject({ code: "ENOENT" });

    for (const phase of ["cold", "warm"]) {
      const cold = phase === "cold";
      expectCalls(await runNx(fixture, allTargets), cold ? allInvocations() : [], root, phase);
      const requests = (await readFile(log, "utf8")).trim().split("\n");
      expect(requests, phase).toHaveLength(cold ? 1 : 2);
      const request = JSON.parse(requests[requests.length - 1]);
      expect(request.grit, phase).toBe(true);
      expect(request.selectors, phase).toHaveLength(3);
      expect(request.selectors, phase).toEqual(
        expect.arrayContaining([{ owner: "fixture" }, { rule: "rule-a" }, { rule: "rule-b" }])
      );
    }

    // Only rule A loses its observation. Its sibling and the owner stay warm.
    await writeFixtureFile(
      root,
      subjectProbe,
      `
const { selectors } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
console.log(JSON.stringify(["fixture-grit " + "b".repeat(64), ...selectors.map(
  (s) => s.rule === "rule-a" ? null : "a".repeat(64)
)]));`
    );
    for (let pass = 0; pass < 2; pass++) {
      expectCalls(
        await runNx(fixture, allTargets),
        ["check --rule rule-a"],
        root,
        `partial ${pass + 1}`
      );
    }
    await writePolicyProbe(root);
    expectCalls(await runNx(fixture, allTargets), [], root, "recovery");
  });

  cacheTest("rejects and recovers from each task-local Git override", async (fixture) => {
    const { root } = fixture;
    const override = ".env.check:policy";
    expectCalls(await runNx(fixture, allTargets), allInvocations(), root);
    // Only the owner task sees the override. Remove it and prove reuse before the next case.
    for (const setting of [
      "GIT_INDEX_FILE=private-file",
      "GIT_CONFIG_GLOBAL=private-file",
      "GIT_CONFIG_COUNT=1\nGIT_CONFIG_KEY_0=core.excludesFile\nGIT_CONFIG_VALUE_0=private-file",
    ]) {
      await writeFixtureFile(root, override, `${setting}\n`);
      for (let pass = 0; pass < 2; pass++) {
        expectCalls(await runNx(fixture, allTargets), ["check --owner fixture"], root, setting);
      }
      await unlink(path.join(root, override));
      expectCalls(await runNx(fixture, allTargets), [], root, setting);
    }
  });

  cacheTest(
    "reuses transport-only Git settings and checks the actual keys at the same count",
    async (fixture) => {
      const { root } = fixture;
      const transport = {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.version",
        GIT_CONFIG_VALUE_0: "HTTP/1.1",
      };
      expectCalls(await runNx(fixture, allTargets, transport), allInvocations(), root);
      expectCalls(await runNx(fixture, allTargets, transport), [], root);
      const changed = {
        ...transport,
        GIT_CONFIG_KEY_0: "core.excludesFile",
        GIT_CONFIG_VALUE_0: "private-file",
      };
      for (let pass = 0; pass < 2; pass++) {
        expectCalls(await runNx(fixture, allTargets, changed), allInvocations(), root);
      }
      expectCalls(await runNx(fixture, allTargets, transport), [], root);
    },
    { skip: process.platform === "win32" }
  );

  cacheTest("rejects input and sync changes and reuses the restored graph", async (fixture) => {
    const { root } = fixture;
    const original = await readFile(path.join(root, "project.json"), "utf8");
    const expected = ["check --rule rule-a", "check --rule rule-b"];
    expectCalls(await runNx(fixture, focusedTargets), expected, root);
    expectCalls(await runNx(fixture, focusedTargets), [], root);
    for (const condition of ["changed input set", "enabled sync generator"]) {
      const project = JSON.parse(original);
      if (condition === "changed input set") project.targets["check:policy"] = { cache: false };
      else project.targets["test:outside"].syncGenerators = ["@nx/js:typescript-sync"];
      await writeFixtureFile(root, "project.json", JSON.stringify(project));
      for (let pass = 0; pass < 2; pass++) {
        expectCalls(await runNx(fixture, focusedTargets), expected, root, condition);
      }
      await writeFixtureFile(root, "project.json", original);
      expectCalls(await runNx(fixture, focusedTargets), [], root, condition);
    }
  });

  cacheTest("tracks Git changes outside Nx filesets without sibling misses", async (fixture) => {
    const { root } = fixture;
    const run = async (expected: readonly string[]) =>
      expectCalls(await runNx(fixture, allTargets), expected, root);
    const changed = ["check --owner fixture", "check --rule rule-b"];
    const member = "subject/b/hidden/member.ts";
    const source = "subject/b/hidden/new.ts";
    await writeFixtureFile(root, subjectProbe, realProbe);
    await writeFixtureFile(root, ".nxignore", "subject/b/hidden/\n");
    await writeFixtureFile(root, ".gitignore", `node_modules/\n.nx/\n${member}\n`);
    await writeFixtureFile(root, member, "export const member = true;\n");
    await git(fixture, "init", "--quiet");
    await run(allInvocations());
    await run([]);
    await writeFixtureFile(root, source, "export const value = 1;\n");
    await run(changed);
    await writeFixtureFile(root, source, "export const value = 2;\n");
    await run(changed);
    await unlink(path.join(root, source));
    await run([]);
    await git(fixture, "add", "-f", "--", member);
    await run(changed);
    await git(fixture, "update-index", "--force-remove", "--", member);
    await run([]);

    // Even a successful evaluator cannot turn a broken observation into a reusable key.
    await writeFixtureFile(
      root,
      subjectProbe,
      'console.log(JSON.stringify(["test " + "a".repeat(64), "b".repeat(64)]));'
    );
    await run(allInvocations());
    await run(allInvocations());
    // Observe the real helper after recovery, in its own Bun process, apart from the Nx host.
    await writeFixtureFile(
      root,
      subjectProbe,
      `${realProbe}
const fromHelper = require("node:module").createRequire(${JSON.stringify(subjectEntry)});
const oclifLoaded = Boolean(require.cache[fromHelper.resolve("@oclif/core")]);
require("node:fs").writeFileSync("${observationLog}", JSON.stringify({ oclifLoaded }));
`
    );
    await run([]);
    expect(JSON.parse(await readFile(path.join(root, observationLog), "utf8"))).toEqual({
      oclifLoaded: false,
    });
  });

  cacheTest(
    "refuses cache reuse for an oversized root pattern and restores the exact-limit result",
    async (fixture) => {
      const { root } = fixture;
      await writeFixtureFile(root, subjectProbe, realProbe);
      await writeFixtureFile(root, ".gitignore", "node_modules/\n.nx/\n");
      await writeFixtureFile(root, ".nxignore", "budget/\n");
      await git(fixture, "init", "--quiet");
      await writeBudgetRule(root);

      // Each POSIX subject costs 123 path units, two for w/ and three for quoting
      // and separation. 224 × 128 = 28,672. Keep the count fixed below 256.
      const files = Array.from({ length: 224 }, (_, i) => `budget/${i}`.padEnd(120, "x") + ".ts");
      const writes = await Promise.allSettled(
        files.map((file) => writeFixtureFile(root, file, "export {};\n"))
      );
      for (const write of writes) if (write.status === "rejected") throw write.reason;
      const exact = path.join(root, files[0]);
      const over = exact.replace(/\.ts$/u, "x.ts");
      const targets = ["habitat:application:budget:bounded", "habitat:rule:rule-a", "check:policy"];
      const run = async (expected: readonly string[]) =>
        expectCalls(await runNx(fixture, targets), expected, root);
      const affected = ["check --instance budget --rule bounded", "check --owner fixture"];
      await run([...affected, "check --rule rule-a"]);
      await run([]);

      // Nx ignores the rename. Even a successful recording command must run
      // again while Catalog cannot observe the selection or its owner.
      await rename(exact, over);
      await run(affected);
      await run(affected);
      await rename(over, exact);
      await run([]);
    },
    { skip: process.platform === "win32" }
  );

  cacheTest(
    "separates workspace edges from changes to the installed evaluator",
    async (fixture) => {
      const { root } = fixture;
      const run = async (expected: readonly string[], reason: string) =>
        expectCalls(await runNx(fixture, allTargets), expected, root, reason);
      await writeFixtureFile(root, ".gitignore", "node_modules/\n.nx/\npatches/\n");
      await git(fixture, "init", "--quiet");
      await git(fixture, "check-ignore", sdkPatch);
      await run(allInvocations(), "initial policy");

      const lock = fixtureLock();
      lock.workspaces.app = { name: "app", dependencies: { lib: "workspace:*" } };
      await writeLock(root, lock);
      await run([], "unrelated workspace dependency");

      await writeFixtureFile(root, sdkPatch, "changed SDK rule\n");
      await run(allInvocations(), "new bytes at the same ignored patch path");

      lock.workspaces[""] = { ...lock.workspaces[""], unresolved: ["engine"] };
      await writeLock(root, lock);
      await run(allInvocations(), "root optional resolution");

      lock.packages.engine = ["engine@1.0.0", "", {}, "sha512-replaced"];
      await writeLock(root, lock);
      await run(allInvocations(), "transitive registry integrity");
    }
  );

  cacheTest("keeps the owner union precise across declared invalidations", async (fixture) => {
    const pattern = ".habitat/rules/rule-b/pattern.md";
    await writeFixtureFile(fixture.root, ".nxignore", `${pattern}\n`);

    expectCalls(await runNx(fixture, ["check:policy"]), ["check --owner fixture"], fixture.root);
    expectCalls(
      await runNx(fixture, [...focusedTargets, "test:outside"]),
      ["check --rule rule-a", "check --rule rule-b", "sentinel"],
      fixture.root
    );
    expectCalls(await runNx(fixture, [...allTargets, "test:outside"]), [], fixture.root);

    await writeFixtureFile(fixture.root, pattern, gritPattern("rule-b", "edited"));
    expectCalls(
      await runNx(fixture, allTargets),
      ["check --owner fixture", "check --rule rule-b"],
      fixture.root
    );
    await writeFixtureFile(fixture.root, pattern, gritPattern("rule-b", "initial runner"));
    expectCalls(await runNx(fixture, allTargets), [], fixture.root);

    // A truncated script exits successfully when launched as a file. Even a
    // successful command while the probe is broken must never be reused.
    await writeFixtureFile(fixture.root, subjectProbe, "");
    for (let run = 0; run < 2; run++) {
      expectCalls(
        await runNx(fixture, [...allTargets, "test:outside"]),
        allInvocations(),
        fixture.root
      );
    }
    await unlink(path.join(fixture.root, subjectProbe));
    expectCalls(await runNx(fixture, allTargets), allInvocations(), fixture.root);
    await writePolicyProbe(fixture.root);
    expectCalls(await runNx(fixture, allTargets), [], fixture.root);

    await writeFixtureFile(fixture.root, "unrelated/notes.txt", "outside the policy union\n");
    await writeFixtureFile(fixture.root, "subject/c/covered.ts", "export const c = 1;\n");
    expectCalls(await runNx(fixture, [...allTargets, "test:outside"]), ["sentinel"], fixture.root);

    await writeFixtureFile(fixture.root, "subject/b/covered.ts", "export const b = 2;\n");
    expectCalls(
      await runNx(fixture, allTargets),
      ["check --owner fixture", "check --rule rule-b"],
      fixture.root
    );

    // Both rules discover manifests through the shared catalog glob. A named
    // input with the same spelling must not hide either edit from the sibling.
    await writeRuleManifest(fixture.root, "rule-b", "subject/b/**/*.tsx", "initial manifest");
    expectCalls(await runNx(fixture, allTargets), allInvocations(), fixture.root);

    await writeRuleManifest(
      fixture.root,
      "rule-a",
      "subject/a/**/*.ts",
      "initial manifest",
      "Updated rule A message."
    );
    expectCalls(await runNx(fixture, allTargets), allInvocations(), fixture.root);

    const addedSource = "subject/a/added.ts";
    await writeFixtureFile(fixture.root, addedSource, "export const added = 1;\n");
    expectCalls(
      await runNx(fixture, allTargets),
      ["check --owner fixture", "check --rule rule-a"],
      fixture.root
    );
    await unlink(path.join(fixture.root, "subject/a/deleted.ts"));
    expectCalls(
      await runNx(fixture, allTargets),
      ["check --owner fixture", "check --rule rule-a"],
      fixture.root
    );

    await writeFixtureFile(
      fixture.root,
      ".habitat/index.json",
      `${JSON.stringify(
        {
          $comment: "changed catalog",
          schemaVersion: 2,
          ownerRoots: { fixture: "." },
        },
        null,
        2
      )}\n`
    );
    expectCalls(await runNx(fixture, allTargets), allInvocations(), fixture.root);

    await writeLock(fixture.root, fixtureLock("0.5.2"));
    expectCalls(await runNx(fixture, allTargets), allInvocations(), fixture.root);

    const explicitRootEnvironment = {
      NX_WORKSPACE_ROOT_PATH: fixture.root,
    };
    expectCalls(
      await runNx(fixture, allTargets, explicitRootEnvironment),
      allInvocations(),
      fixture.root
    );
  });
});

async function createFixture(root: string, signal: AbortSignal): Promise<NxFixture> {
  const invocationLog = path.join(root, "invocations.jsonl");

  await writeFixtureFile(
    root,
    "package.json",
    `${JSON.stringify(
      {
        name: "fixture",
        version: "1.0.0",
        private: true,
        packageManager: "bun@1.5.0",
        dependencies,
        optionalDependencies: { engine: "1.0.0" },
        patchedDependencies,
      },
      null,
      2
    )}\n`
  );
  await writeFixtureFile(root, "bunfig.toml", '[install]\nlinker = "isolated"\n');
  await writeFixtureFile(root, sdkPatch, "original SDK rule\n");
  await writeLock(root, fixtureLock());
  await writeFixtureFile(
    root,
    "project.json",
    `${JSON.stringify(
      {
        name: "fixture",
        targets: {
          "test:outside": {
            cache: true,
            command: "habitat sentinel",
            inputs: ["{workspaceRoot}/unrelated/**/*"],
            outputs: [],
          },
        },
      },
      null,
      2
    )}\n`
  );
  await writeFixtureFile(
    root,
    "nx.json",
    `${JSON.stringify(
      {
        $schema: path.join(repositoryRoot, "node_modules/nx/schemas/nx-schema.json"),
        neverConnectToCloud: true,
        plugins: [habitatNxPlugin],
        // Bare strings can resolve to named inputs. Neither a source edit
        // nor a selector-only edit may be hidden by a name collision.
        namedInputs: {
          "{workspaceRoot}/subject/b": ["{workspaceRoot}/package.json"],
          "{workspaceRoot}/subject/b/**/*": ["{workspaceRoot}/package.json"],
          "{workspaceRoot}/.habitat/**": ["{workspaceRoot}/package.json"],
          "{workspaceRoot}/.habitat/**/rule.json": ["{workspaceRoot}/unrelated/**/*"],
          "{workspaceRoot}/.habitat/rules/rule-a/rule.json": ["{workspaceRoot}/package.json"],
          "{workspaceRoot}/.habitat/rules/rule-b/rule.json": ["{workspaceRoot}/package.json"],
        },
      },
      null,
      2
    )}\n`
  );
  await writeFixtureFile(
    root,
    ".habitat/index.json",
    `${JSON.stringify({ schemaVersion: 2, ownerRoots: { fixture: "." } }, null, 2)}\n`
  );
  await writeRule(root, "rule-a", "subject/a/**/*.ts", "initial manifest");
  await writeRule(root, "rule-b", "subject/(?![^/]+/excluded/)*/**/*.{ts,tsx}", "initial manifest");
  await writeFixtureFile(root, "subject/a/covered.ts", "export const a = 1;\n");
  await writeFixtureFile(root, "subject/a/changed.ts", "export const changed = 1;\n");
  await writeFixtureFile(root, "subject/a/deleted.ts", "export const deleted = true;\n");
  await writeFixtureFile(root, "subject/b/covered.ts", "export const b = 1;\n");
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(path.join(repositoryRoot, "node_modules/nx"), path.join(root, "node_modules/nx"));
  // Isolate the fileset assertions from the separate Git observation test.
  await writePolicyProbe(root);

  const shim = path.join(root, "bin/habitat");
  await writeFixtureFile(
    root,
    "bin/habitat",
    `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
appendFileSync(
  process.env.HABITAT_INVOCATION_LOG,
  JSON.stringify({
    target: process.env.NX_TASK_TARGET_TARGET,
    args: process.argv.slice(2),
    cwd: process.cwd()
  }) + "\\n"
);
`
  );
  await chmod(shim, 0o755);

  return { invocationLog, root, signal };
}

async function writePolicyProbe(root: string): Promise<void> {
  await writeFixtureFile(
    root,
    subjectProbe,
    `
const { appendFileSync, readFileSync } = require("node:fs");
const request = JSON.parse(readFileSync(0, "utf8"));
appendFileSync("${observationLog}", JSON.stringify(request) + "\\n");
console.log(JSON.stringify(["fixture-grit " + "b".repeat(64), ...request.selectors.map(() => "a".repeat(64))]));
`
  );
}

async function git(fixture: NxFixture, ...args: string[]): Promise<void> {
  const result = await runCommand("git", args, {
    cwd: fixture.root,
    signal: fixture.signal,
    env: nativeNxEnvironment(fixture),
  });
  expect(result.exitCode, result.stderr).toBe(0);
}

async function writeBudgetRule(root: string): Promise<void> {
  // Compatibility rules use a different acquisition path without the root-pattern limit.
  const blueprint = ".habitat/blueprints/budget";
  await writeFixtureFile(root, `${blueprint}/bounded.md`, gritPattern("bounded", "selection"));
  await writeFixtureFile(
    root,
    `${blueprint}/blueprint.toml`,
    `schemaVersion = 1
id = "budget"
version = 1

[[rules]]
id = "bounded"
lane = "enforced"
message = "Check the selected files."
remediate = "Repair the selection."
[rules.runner]
name = "grit"
pattern = "bounded.md"
patternName = "bounded"
[rules.runner.acquisition]
kind = "check"
rootRoles = []
selections = []
rootPatterns = [{ rootRole = "project", patterns = ["budget/*.ts"] }]

[instance]
manifest = "habitat.toml"
anchorRoot = "project"
selections = []
[[instance.roots]]
id = "project"
required = true
kind = "directory"
`
  );
  await writeFixtureFile(
    root,
    "habitat.toml",
    `schemaVersion = 1
id = "budget"
ownerProject = "fixture"
blueprint = "budget"
blueprintVersion = 1
[roots]
project = "."
[selections]
`
  );
}

async function writeRule(
  root: string,
  id: "rule-a" | "rule-b",
  coverage: string,
  title: string
): Promise<void> {
  await writeRuleManifest(root, id, coverage, title);
  const ruleRoot = `.habitat/rules/${id}`;
  await writeFixtureFile(root, `${ruleRoot}/baseline.json`, "[]\n");
  await writeFixtureFile(root, `${ruleRoot}/pattern.md`, gritPattern(id, "initial runner"));
}

function fixtureLock(cliVersion = "0.5.1"): BunLockFile {
  return {
    lockfileVersion: 2,
    configVersion: 1,
    workspaces: {
      "": { name: "fixture", dependencies, optionalDependencies: { engine: "1.0.0" } },
      app: { name: "app" },
      lib: { name: "lib" },
    },
    patchedDependencies,
    packages: {
      app: ["app@workspace:app"],
      lib: ["lib@workspace:lib"],
      nx: [`nx@${nxVersion}`, "", {}, "sha512-nx"],
      "@habitat-ai/cli": [
        `@habitat-ai/cli@${cliVersion}`,
        "",
        { dependencies: { "@habitat-ai/sdk": "0.5.1" } },
        "sha512-cli",
      ],
      "@habitat-ai/sdk": [
        "@habitat-ai/sdk@0.5.1",
        "",
        { dependencies: { engine: "1.0.0" } },
        "sha512-sdk",
      ],
      engine: ["engine@1.0.0", "", {}, "sha512-initial"],
    },
  };
}

async function writeLock(root: string, lock: BunLockFile): Promise<void> {
  await writeFixtureFile(root, "bun.lock", `${JSON.stringify(lock, null, 2)}\n`);
}

async function writeRuleManifest(
  root: string,
  id: "rule-a" | "rule-b",
  coverage: string,
  title: string,
  message = `${id} found a fixture violation.`
): Promise<void> {
  const ruleRoot = `.habitat/rules/${id}`;
  const rule = {
    schemaVersion: 2,
    id,
    title,
    placement: { niche: "fixture", blueprint: "_self", category: "quality" },
    operation: { kind: "check" },
    ownerProject: "fixture",
    lane: "enforced",
    forbids: `${id} fixture violation`,
    why: `${id} exercises native Nx hashing.`,
    remediate: `Repair ${id}.`,
    message,
    pathCoverage: [{ kind: "exact-path", patterns: [coverage] }],
    supportFiles: { baseline: `${ruleRoot}/baseline.json` },
    hookCheck: true,
    runner: {
      name: "grit",
      files: { pattern: `${ruleRoot}/pattern.md` },
      patternName: id.replace("-", "_"),
      acquisition: { kind: "check", roots: id === "rule-b" ? ["subject/b"] : ["."] },
    },
  };

  await writeFixtureFile(root, `${ruleRoot}/rule.json`, `${JSON.stringify(rule, null, 2)}\n`);
}

function gritPattern(id: string, marker: string): string {
  return `# ${id} ${marker}\n\n\`\`\`grit\nlanguage js(typescript)\n\`fixture()\`\n\`\`\`\n`;
}

async function writeFixtureFile(
  root: string,
  relativePath: string,
  contents: string
): Promise<void> {
  const destination = path.join(root, relativePath);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, contents);
}

async function runNx(
  fixture: NxFixture,
  targets: string | readonly string[],
  environment: Readonly<Record<string, string>> = {}
): Promise<readonly Invocation[]> {
  const before = await readInvocations(fixture.invocationLog);
  const profile = path.join(fixture.root, ".nx", `profile-${randomUUID()}.json`);
  const env = nativeNxEnvironment(fixture, { ...environment, NX_PROFILE: profile });
  const requested = typeof targets === "string" ? [targets] : targets;
  const expectedIds = requested.map((target) => `fixture:${target}`).sort();
  const args =
    typeof targets === "string"
      ? ["run", `fixture:${targets}`, "--output-style=static"]
      : [
          "run-many",
          "--projects=fixture",
          `--targets=${targets.join(",")}`,
          "--parallel=1",
          "--outputStyle=static",
        ];
  const result = await runCommand(process.execPath, [nxCli, ...args], {
    cwd: fixture.root,
    env,
    signal: fixture.signal,
    timeoutMs: NATIVE_NX_COMMAND_TIMEOUT_MS,
  });
  if (result.exitCode !== 0) {
    throw new Error(`Native Nx fixture failed:\n${result.stderr}\n${result.stdout}`);
  }

  // A silent shim alone cannot distinguish a cache hit from an unscheduled task.
  const calls = (await readInvocations(fixture.invocationLog)).slice(before.length);
  const events: ProfileEvent[] = JSON.parse(await readFile(profile, "utf8"));
  const completed = events.filter((event) => event.ph === "X");
  expect(completed.map((event) => event.name).sort()).toEqual(expectedIds);
  const fresh: string[] = [];
  for (const {
    name,
    args: { status },
  } of completed) {
    if (status === "success") fresh.push(name);
    else expect(["local-cache", "local-cache-kept-existing"], name).toContain(status);
  }
  expect(fresh.sort()).toEqual(calls.map(({ target }) => `fixture:${target}`).sort());
  return calls;
}

function nativeNxEnvironment(
  fixture: NxFixture,
  environment: Readonly<Record<string, string>> = {}
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HABITAT_INVOCATION_LOG: fixture.invocationLog,
    NO_COLOR: "1",
    NX_DAEMON: "false",
    NX_CACHE_DIRECTORY: path.join(fixture.root, ".nx/cache"),
    NX_ISOLATE_PLUGINS: "false",
    NX_SKIP_REMOTE_CACHE: "true",
    NX_TASKS_RUNNER_DYNAMIC_OUTPUT: "false",
    NX_WORKSPACE_DATA_DIRECTORY: path.join(fixture.root, ".nx/workspace-data"),
    PATH: `${path.join(fixture.root, "bin")}${path.delimiter}${process.env.PATH ?? ""}`,
  };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_CONFIG_GLOBAL;
  delete env.GIT_CONFIG_SYSTEM;
  delete env.GIT_CONFIG_NOSYSTEM;
  delete env.GIT_CONFIG_PARAMETERS;
  delete env.GIT_CONFIG_COUNT;
  delete env.GIT_CONFIG_KEY_0;
  delete env.GIT_CONFIG_VALUE_0;
  delete env.FORCE_COLOR;
  delete env.HABITAT_COMMAND_TIMEOUT_MS;
  delete env.NX_DRY_RUN;
  delete env.NX_PROFILE;
  delete env.NX_DISABLE_NX_CACHE;
  delete env.NX_PROJECT_GRAPH_CACHE_DIRECTORY;
  delete env.NX_SKIP_NX_CACHE;
  delete env.NX_WORKSPACE_ROOT_PATH;
  Object.assign(env, environment);
  return env;
}

function expectCalls(
  invocations: readonly Invocation[],
  expected: readonly string[],
  workspaceRoot: string,
  condition?: string
): void {
  expect(invocations.map(({ args }) => args.join(" ")).sort(), condition).toEqual(
    [...expected].sort()
  );
  expect(
    invocations.every(({ cwd }) => cwd === workspaceRoot),
    condition
  ).toBe(true);
}

function allInvocations(): readonly string[] {
  return ["check --owner fixture", "check --rule rule-a", "check --rule rule-b"];
}

async function readInvocations(log: string): Promise<readonly Invocation[]> {
  try {
    return (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Invocation);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function removeFixture(root: string): Promise<void> {
  const stats = await lstat(root);
  const canonical = await realpath(root);
  const basename = path.basename(canonical);
  const suffix = basename.slice(FIXTURE_PREFIX.length);
  if (
    !stats.isDirectory() ||
    stats.isSymbolicLink() ||
    canonical !== root ||
    path.dirname(canonical) !== temporaryParent ||
    !basename.startsWith(FIXTURE_PREFIX) ||
    suffix.length !== 6 ||
    !/^[A-Za-z0-9]+$/u.test(suffix)
  ) {
    throw new Error(`Refusing to remove unexpected native Nx fixture: ${root}`);
  }
  await rm(canonical, { recursive: true, force: false });
}
