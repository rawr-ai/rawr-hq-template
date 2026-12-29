import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import { expect } from "vitest";
import {
  type AgentPluginNativeBinaries,
  type AgentPluginNativeFixture,
  createAgentPluginNativeFixture,
} from "./agent-plugin-native-fixture";
import {
  assertAgentPluginTrace,
  receiveAgentPluginTelemetry,
  runAgentPluginCommand,
} from "./agent-plugin-telemetry-matrix";

const execFileAsync = promisify(execFile);
const encoder = new TextEncoder();
const ResultSchema = Type.Object({ operation: Type.String(), result: Type.Unknown() });
const EnvelopeSchema = Type.Object({
  body: Type.Object({
    contentAuthority: Type.String(),
    members: Type.Array(Type.Object({ pluginId: Type.String() })),
    ownershipClaims: Type.Array(Type.Unknown()),
  }),
  releaseInputDigest: Type.String({ pattern: "^ri1_[a-f0-9]{64}$" }),
});
const ProviderResultSchema = Type.Object({
  operation: Type.String(),
  classification: Type.String(),
  selection: Type.Object({
    repositoryIdentity: Type.String(),
    sourceCommit: Type.String(),
    sourceTree: Type.String(),
    releaseInputDigest: Type.String(),
    releaseSetDigest: Type.Union([Type.String(), Type.Null()]),
    pluginIds: Type.Array(Type.String()),
  }),
  targets: Type.Array(
    Type.Object({
      target: Type.Object({ provider: Type.String(), home: Type.String() }),
      classification: Type.String(),
      operations: Type.Array(Type.Object({ kind: Type.String() })),
      facts: Type.Array(
        Type.Object({ kind: Type.String(), subject: Type.String(), detail: Type.String() })
      ),
      issues: Type.Array(Type.Unknown()),
    })
  ),
  issues: Type.Array(Type.Unknown()),
});
const CodexInventorySchema = Type.Object({
  installed: Type.Array(
    Type.Object({
      pluginId: Type.String(),
      installed: Type.Boolean(),
      enabled: Type.Boolean(),
      version: Type.String(),
    })
  ),
});
const CodexMarketplaceInventorySchema = Type.Object({
  marketplaces: Type.Array(Type.Object({ name: Type.String(), root: Type.String() })),
});
const CodexPinConfigSchema = Type.Object({
  marketplaces: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  plugins: Type.Record(Type.String(), Type.Object({ enabled: Type.Boolean() })),
});
const ClaudeInventorySchema = Type.Array(
  Type.Object({
    id: Type.String(),
    scope: Type.String(),
    enabled: Type.Boolean(),
    version: Type.String(),
    installPath: Type.Optional(Type.String()),
    readFromFolder: Type.Optional(Type.Unknown()),
  })
);

type ProviderResult = Static<typeof ProviderResultSchema>;
type ClaudeInventory = Static<typeof ClaudeInventorySchema>;

/** Qualifies Codex's native marketplace transition with an installed disabled member. */
export async function verifyCodexDisabledMarketplacePin(input: {
  readonly root: string;
  readonly binaries: Pick<AgentPluginNativeBinaries, "codex" | "git">;
  readonly signal?: AbortSignal;
}) {
  const fixture = await createAgentPluginNativeFixture(input.root, input.binaries, input.signal);
  const options = {
    cwd: fixture.workspaceRoot,
    env: fixture.env,
    encoding: "utf8" as const,
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
    killSignal: "SIGKILL" as const,
  };
  const runNative = async (binary: keyof typeof input.binaries, ...args: string[]) => {
    input.signal?.throwIfAborted();
    const result = await execFileAsync(input.binaries[binary], args, options);
    input.signal?.throwIfAborted();
    return result.stdout.trim();
  };
  expect(await runNative("codex", "--version")).toBe("codex-cli 0.180.0");

  const marker = ".agents/plugins/fixture-pin.txt";
  const oldPin = "fixture-before";
  const newPin = "fixture-after";
  for (const pin of [oldPin, newPin]) {
    await writeFile(join(fixture.workspaceRoot, marker), `${pin}\n`);
    await runNative("git", "add", marker);
    await runNative("git", "commit", "-m", `Record marketplace pin ${pin}`);
    await runNative("git", "tag", pin);
  }

  const configPath = join(fixture.homes.codex, "config.toml");
  const readConfig = async () =>
    checked(CodexPinConfigSchema, parseToml(await readFile(configPath, "utf8")));
  const marketplaces = async () =>
    checked(
      CodexMarketplaceInventorySchema,
      JSON.parse(await runNative("codex", "plugin", "marketplace", "list", "--json"))
    ).marketplaces.filter(({ name }) => name === fixture.marketplaceIdentity);
  const addMarketplace = (pin: string) =>
    runNative(
      "codex",
      "plugin",
      "marketplace",
      "add",
      fixture.remoteUrl,
      "--ref",
      pin,
      "--sparse",
      ".agents/plugins",
      "--sparse",
      fixture.pluginRoot,
      "--json"
    );
  const assertMarketplace = async (pin: string) => {
    const registrations = await marketplaces();
    expect(registrations).toHaveLength(1);
    expect((await readConfig()).marketplaces?.[fixture.marketplaceIdentity]).toMatchObject({
      source_type: "git",
      source: fixture.remoteUrl,
      ref: pin,
    });
    expect(await readFile(join(registrations[0]!.root, marker), "utf8")).toBe(`${pin}\n`);
  };
  const version = "0.0.1";
  const cache = join(
    fixture.homes.codex,
    "plugins/cache",
    fixture.marketplaceIdentity,
    fixture.pluginName
  );
  const cachedMember = join(cache, version);
  const assertDisabledMember = async () => {
    const { installed } = checked(
      CodexInventorySchema,
      JSON.parse(
        await runNative(
          "codex",
          "plugin",
          "list",
          "--json",
          "--marketplace",
          fixture.marketplaceIdentity
        )
      )
    );
    expect(installed.filter(({ pluginId }) => pluginId === fixture.selector)).toMatchObject([
      { pluginId: fixture.selector, installed: true, enabled: false, version },
    ]);
  };

  await addMarketplace(oldPin);
  await runNative("codex", "plugin", "add", fixture.selector, "--json");
  const config = await readConfig();
  expect(config.plugins[fixture.selector]?.enabled).toBe(true);
  const disabledEntry = { ...config.plugins[fixture.selector], enabled: false };
  await writeFile(
    configPath,
    stringifyToml({ ...config, plugins: { ...config.plugins, [fixture.selector]: disabledEntry } })
  );
  await assertMarketplace(oldPin);
  await assertDisabledMember();
  expect((await readConfig()).plugins[fixture.selector]).toEqual(disabledEntry);
  expect(await readdir(cache)).toEqual([version]);
  for (const relative of pluginFiles) {
    const source = join(fixture.workspaceRoot, fixture.pluginRoot, fixture.pluginName, relative);
    expect(await readFile(join(cachedMember, relative))).toEqual(await readFile(source));
  }
  const cachedFiles = await snapshotFiles(cachedMember);

  // The transition invokes only the two native marketplace mutations.
  await runNative(
    "codex",
    "plugin",
    "marketplace",
    "remove",
    fixture.marketplaceIdentity,
    "--json"
  );
  expect(await marketplaces()).toEqual([]);
  const removedConfig = await readConfig();
  expect(removedConfig.marketplaces?.[fixture.marketplaceIdentity]).toBeUndefined();
  expect(removedConfig.plugins[fixture.selector]).toEqual(disabledEntry);
  expect(await readdir(cache)).toEqual([version]);
  expect(await snapshotFiles(cachedMember)).toEqual(cachedFiles);

  await addMarketplace(newPin);
  await assertMarketplace(newPin);
  await assertDisabledMember();
  expect((await readConfig()).plugins[fixture.selector]).toEqual(disabledEntry);
  expect(await readdir(cache)).toEqual([version]);
  expect(await snapshotFiles(cachedMember)).toEqual(cachedFiles);
}

/** Exercises only the installed command boundary against owned Git and real native homes. */
export async function verifyAgentPluginNativeLifecycle(input: {
  readonly cliRoot: string;
  readonly root: string;
  readonly binaries: AgentPluginNativeBinaries;
  readonly signal?: AbortSignal;
}) {
  input.signal?.throwIfAborted();
  const fixture = await createAgentPluginNativeFixture(input.root, input.binaries, input.signal);
  input.signal?.throwIfAborted();
  const telemetry = await receiveAgentPluginTelemetry();
  const instances = new Set<string>();
  const receipts: { command: string; procedure: string; code: number }[] = [];
  const env: NodeJS.ProcessEnv = { ...fixture.env };
  const stagedFlags = [
    "--content-workspace",
    fixture.workspaceRoot,
    "--repository-identity",
    fixture.expectedRepositoryIdentity,
    "--content-authority",
    fixture.contentAuthority,
    "--remote-name",
    fixture.remoteName,
    "--remote-url",
    fixture.remoteUrl,
    "--ref",
    fixture.refName,
    "--release-input",
    fixture.releaseInputPath,
    "--plugin-root",
    fixture.pluginRoot,
  ];
  const locatorFlags = [
    "--content-workspace",
    fixture.workspaceRoot,
    "--repository-identity",
    fixture.expectedRepositoryIdentity,
  ];
  const targetFlags = (homes: Readonly<{ codex: string; claude: string }>) => [
    "--target",
    `codex=${homes.codex}`,
    "--target",
    `claude=${homes.claude}`,
  ];
  const channelFlags = [
    "--channel",
    "current-main",
    ...locatorFlags,
    ...targetFlags(fixture.homes),
  ];
  const initialNativeOperations = [
    { kind: "marketplace-added", identity: fixture.marketplaceIdentity },
    { kind: "plugin-installed", selector: fixture.selector },
  ];
  const run = async (
    command: string,
    procedure: string,
    flags: readonly string[],
    code = 0,
    stdin?: Uint8Array
  ) => {
    input.signal?.throwIfAborted();
    telemetry.requests.length = 0;
    const selection = { commandId: `agent:plugins:${command}`, procedure };
    const result = await runAgentPluginCommand({
      cliRoot: input.cliRoot,
      cwd: command === "list" ? fixture.root : fixture.workspaceRoot,
      env: { ...env, HABITAT_TELEMETRY: telemetry.configuration(selection) },
      args: ["agent", "plugins", ...command.split(":"), ...flags],
      stdin,
      timeoutMs: 90_000,
      signal: input.signal,
    });
    const context = `${command} ${flags.join(" ")}\n${result.stdout}\n${result.stderr}`;
    expect(result.code, context).toBe(code);
    expect(result.stderr, context).toBe("");
    expect(telemetry.errors).toEqual([]);
    const instance = assertAgentPluginTrace({
      requests: telemetry.requests,
      ...selection,
    });
    expect(instances.has(instance)).toBe(false);
    instances.add(instance);
    receipts.push({ command, procedure, code });
    return result.stdout;
  };
  const json = async (
    command: string,
    procedure: string,
    flags: readonly string[],
    code = 0,
    stdin?: Uint8Array
  ) => {
    const stdout = await run(command, procedure, [...flags, "--json"], code, stdin);
    const result = checked(ResultSchema, JSON.parse(stdout));
    expect(result.operation).toBe(procedure);
    expect(stdout).toBe(`${JSON.stringify(result)}\n`);
    return result.result;
  };
  const git = async (args: readonly string[]) => {
    input.signal?.throwIfAborted();
    const result = await execFileAsync(input.binaries.git, [...args], {
      cwd: fixture.workspaceRoot,
      env: fixture.env,
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
      killSignal: "SIGKILL",
    });
    input.signal?.throwIfAborted();
    return result.stdout.trim();
  };
  const write = async (relative: string, bytes: string | Uint8Array) => {
    input.signal?.throwIfAborted();
    const path = join(fixture.workspaceRoot, relative);
    await mkdir(dirname(path), { recursive: true });
    input.signal?.throwIfAborted();
    await writeFile(path, bytes, { mode: 0o644 });
  };
  const inventory = async (homes: Readonly<{ codex: string; claude: string }>) => {
    input.signal?.throwIfAborted();
    const nativeEnv = { ...fixture.env, CODEX_HOME: homes.codex, CLAUDE_CONFIG_DIR: homes.claude };
    const options = {
      cwd: fixture.workspaceRoot,
      env: nativeEnv,
      encoding: "utf8" as const,
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
      killSignal: "SIGKILL" as const,
    };
    const codex = await execFileAsync(input.binaries.codex, ["plugin", "list", "--json"], options);
    input.signal?.throwIfAborted();
    const claude = await execFileAsync(
      input.binaries.claude,
      ["plugin", "list", "--json"],
      options
    );
    input.signal?.throwIfAborted();
    expect(codex.stderr).toBe("");
    expect(claude.stderr).toBe("");
    return {
      codex: checked(CodexInventorySchema, JSON.parse(codex.stdout)),
      claude: checked(ClaudeInventorySchema, JSON.parse(claude.stdout)),
    };
  };
  const assertInstalled = async (
    homes: Readonly<{ codex: string; claude: string }>,
    builtins: ClaudeInventory
  ) => {
    const observed = await inventory(homes);
    expect(observed.codex.installed).toHaveLength(1);
    expect(observed.codex.installed[0]).toMatchObject({
      pluginId: fixture.selector,
      installed: true,
      enabled: true,
      version: "0.0.1",
    });
    expect(observed.claude.filter(({ id }) => id !== fixture.selector)).toEqual(builtins);
    expect(observed.claude.filter(({ id }) => id === fixture.selector)).toMatchObject([
      {
        id: fixture.selector,
        installPath: expect.any(String),
        enabled: true,
        scope: "user",
        version: "0.0.1",
      },
    ]);
    for (const home of Object.values(homes)) {
      for (const relative of pluginFiles) {
        const cached = join(
          home,
          "plugins/cache",
          fixture.marketplaceIdentity,
          fixture.pluginName,
          "0.0.1",
          relative
        );
        const source = join(
          fixture.workspaceRoot,
          fixture.pluginRoot,
          fixture.pluginName,
          relative
        );
        expect(await readFile(cached)).toEqual(await readFile(source));
      }
    }
    return observed;
  };

  try {
    const empty = await inventory(fixture.homes);
    expect(empty.codex.installed).toEqual([]);
    // Native Claude can list built-in plugins even before the first install.
    const builtins = empty.claude;
    expect(builtins.every(({ id }) => id.endsWith("@builtin"))).toBe(true);
    const blocked = await json("status", "providers.status", channelFlags, 2);
    expect(blocked).toMatchObject({
      operation: "status",
      classification: "Blocked",
      selection: null,
      issues: [expect.objectContaining({ code: "SelectionRejected" })],
      targets: [
        {
          target: { provider: "claude", home: fixture.homes.claude },
          classification: "Blocked",
          facts: [],
          operations: [],
        },
        {
          target: { provider: "codex", home: fixture.homes.codex },
          classification: "Blocked",
          facts: [],
          operations: [],
        },
      ],
    });
    expect(await inventory(fixture.homes)).toEqual(empty);

    const body = {
      schemaVersion: 1,
      contentAuthority: fixture.contentAuthority,
      members: [{ kind: "agent-plugin", pluginId: fixture.pluginName, vendor: [], curation: [] }],
      ownershipClaims: [],
      locks: [],
      qualityPolicies: [],
    };
    const encoded = await run(
      "check",
      "releases.releaseInputRecord",
      ["--mode", "release-input-record"],
      0,
      encoder.encode(JSON.stringify(body))
    );
    const encodedEnvelope = checked(EnvelopeSchema, JSON.parse(encoded));
    expect(encodedEnvelope.body).toEqual(body);
    expect(encoded.endsWith("\n")).toBe(true);
    expect(
      await run(
        "check",
        "releases.releaseInputRecord",
        ["--mode", "release-input-record"],
        0,
        encoder.encode(encoded)
      )
    ).toBe(encoded);
    await write(fixture.releaseInputPath, encoded);
    await git(["add", "--all"]);

    const beforeRefresh = await git(["write-tree"]);
    const refreshed = checked(
      Type.Object({
        kind: Type.Literal("ReleaseInputCandidateReady"),
        envelopeText: Type.String(),
        releaseInputDigest: Type.String(),
        byteLength: Type.Number(),
      }),
      await json("check", "releases.refreshReleaseInput", [
        "--mode",
        "release-input-refresh",
        ...stagedFlags,
        "--member",
        fixture.pluginName,
      ])
    );
    expect(await git(["write-tree"])).toBe(beforeRefresh);
    expect(await readFile(join(fixture.workspaceRoot, fixture.releaseInputPath), "utf8")).toBe(
      encoded
    );
    const releaseInput = checked(EnvelopeSchema, JSON.parse(refreshed.envelopeText));
    expect(releaseInput.body.ownershipClaims).toEqual([
      { kind: "skill", identity: "fixture", ownerPluginId: fixture.pluginName },
    ]);
    expect(releaseInput.releaseInputDigest).toBe(refreshed.releaseInputDigest);
    expect(encoder.encode(refreshed.envelopeText).byteLength).toBe(refreshed.byteLength);
    await write(fixture.releaseInputPath, refreshed.envelopeText);
    await git(["add", "--all"]);
    expect(
      await run("check", "releases.refreshReleaseInput", [
        "--mode",
        "release-input-refresh",
        ...stagedFlags,
        "--member",
        fixture.pluginName,
      ])
    ).toBe(refreshed.envelopeText);
    expect(
      await json("check", "releases.checkRepository", [
        "--mode",
        "repository-staged",
        ...stagedFlags,
      ])
    ).toMatchObject({
      kind: "StagedRepositoryEligible",
      repositoryIdentity: fixture.expectedRepositoryIdentity,
      refName: fixture.refName,
    });
    await git(["commit", "-m", "Review installed CLI release input"]);
    const sourceCommit = await git(["rev-parse", "HEAD^{commit}"]);
    const sourceTree = await git(["rev-parse", "HEAD^{tree}"]);
    const cleanFlags = [
      ...stagedFlags,
      "--source-commit",
      sourceCommit,
      "--source-tree",
      sourceTree,
    ];
    expect(
      await json("check", "releases.checkRepository", ["--mode", "repository-clean", ...cleanFlags])
    ).toMatchObject({
      kind: "CleanRepositoryEligible",
      repositoryIdentity: fixture.expectedRepositoryIdentity,
      sourceCommit,
      sourceTree,
    });
    for (const selector of [["--plugin", fixture.pluginName], ["--complete-set"]]) {
      expect(
        await json("check", "releases.check", ["--mode", "release", ...cleanFlags, ...selector])
      ).toMatchObject({ kind: "EligibleReport" });
    }

    const output = join(fixture.packageOutputRoot, "fixture.zip");
    const packageFlags = [
      ...cleanFlags,
      "--plugin",
      fixture.pluginName,
      "--format",
      "cowork-v1",
      "--output",
      output,
    ];
    const packaged = checked(
      Type.Object({ kind: Type.Literal("OutputReplacedVerified"), packageDigest: Type.String() }),
      await json("package", "packaging.package", packageFlags)
    );
    const archive = await readFile(output);
    expect(packaged.packageDigest).toBe(
      `pkg1_${createHash("sha256").update(archive).digest("hex")}`
    );
    const published = await lstat(output);
    expect(published.mode & 0o777).toBe(0o644);
    input.signal?.throwIfAborted();
    const listing = await execFileAsync("/usr/bin/unzip", ["-Z1", output], {
      env: fixture.env,
      encoding: "utf8",
      timeout: 10_000,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
    });
    input.signal?.throwIfAborted();
    expect(listing.stdout.trim().split("\n")).toEqual(pluginFiles);
    for (const relative of pluginFiles) {
      input.signal?.throwIfAborted();
      const extracted = await execFileAsync("/usr/bin/unzip", ["-p", output, relative], {
        env: fixture.env,
        encoding: "buffer",
        timeout: 10_000,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
      });
      input.signal?.throwIfAborted();
      expect(extracted.stdout).toEqual(
        await readFile(
          join(fixture.workspaceRoot, fixture.pluginRoot, fixture.pluginName, relative)
        )
      );
    }
    expect(await json("package", "packaging.package", packageFlags)).toMatchObject({
      kind: "ReadOnlyConverged",
      packageDigest: packaged.packageDigest,
    });
    expect(await readFile(output)).toEqual(archive);
    expect((await lstat(output)).ino).toBe(published.ino);
    expect((await lstat(output)).mtimeMs).toBe(published.mtimeMs);

    const testFlags = [
      ...cleanFlags,
      "--complete-set",
      "--disposable-root",
      fixture.disposableRoot,
      ...targetFlags(fixture.disposableHomes),
    ];
    const tested = checked(ProviderResultSchema, await json("test", "providers.test", testFlags));
    assertProviderResult(
      tested,
      "test",
      "Changed",
      fixture.disposableHomes,
      builtins,
      initialNativeOperations
    );
    await assertInstalled(fixture.disposableHomes, builtins);
    const testedAgain = checked(
      ProviderResultSchema,
      await json("test", "providers.test", testFlags)
    );
    assertProviderResult(testedAgain, "test", "Converged", fixture.disposableHomes, builtins);
    expect(testedAgain.targets.flatMap((target) => target.operations)).toEqual([]);
    await assertInstalled(fixture.disposableHomes, builtins);
    expect(await inventory(fixture.homes)).toEqual(empty);

    const sourceRef = "refs/tags/native-fixture-v1";
    await git(["tag", sourceRef.slice("refs/tags/".length), sourceCommit]);
    const channelBody = {
      schemaVersion: 3,
      channel: "current-main",
      contentAuthority: fixture.contentAuthority,
      sourceRepositoryIdentity: fixture.expectedRepositoryIdentity,
      sourceRepositoryUrl: fixture.repositoryUrl,
      sourceRef,
      contentCommit: sourceCommit,
      contentTree: sourceTree,
      releaseInputDigest: releaseInput.releaseInputDigest,
    };
    const record = await run("check", "governance.currentMainRecord", [
      "--mode",
      "current-main-record",
      "--current-main-body-json",
      JSON.stringify(channelBody),
    ]);
    expect(JSON.parse(record)).toEqual(channelBody);
    expect(
      await run("check", "governance.currentMainRecord", [
        "--mode",
        "current-main-record",
        "--current-main-record-json",
        record,
      ])
    ).toBe(record);
    await write(".habitat/agent-plugin-lifecycle/channels/current-main.json", record);
    await git(["add", "--all"]);
    await git(["commit", "-m", "Review installed CLI current-main selection"]);
    expect(
      await json("check", "governance.currentMainSelection", [
        "--mode",
        "current-main-selection",
        ...locatorFlags,
      ])
    ).toEqual({ kind: "CURRENT_ELIGIBLE", selection: channelBody });

    await verifyClaudeRegistrationPreview({
      fixture,
      builtins,
      claude: input.binaries.claude,
      signal: input.signal,
      preview: (home) =>
        json("sync", "providers.sync", [
          "--dry-run",
          "--channel",
          "current-main",
          ...locatorFlags,
          "--target",
          `claude=${home}`,
        ]),
    });

    const drifted = checked(
      ProviderResultSchema,
      await json("status", "providers.status", channelFlags, 1)
    );
    expect(drifted.classification).toBe("Drifted");
    expect(drifted.targets.flatMap((target) => target.operations)).toEqual([]);
    expect(await inventory(fixture.homes)).toEqual(empty);
    const synced = checked(
      ProviderResultSchema,
      await json("sync", "providers.sync", channelFlags)
    );
    assertProviderResult(
      synced,
      "sync",
      "Changed",
      fixture.homes,
      builtins,
      initialNativeOperations
    );
    expect(synced.selection).toMatchObject({
      sourceCommit,
      sourceTree,
      releaseInputDigest: releaseInput.releaseInputDigest,
      pluginIds: [fixture.pluginName],
    });
    const installed = await assertInstalled(fixture.homes, builtins);
    const syncedAgain = checked(
      ProviderResultSchema,
      await json("sync", "providers.sync", channelFlags)
    );
    assertProviderResult(syncedAgain, "sync", "Converged", fixture.homes, builtins);
    expect(syncedAgain.targets.flatMap((target) => target.operations)).toEqual([]);
    const status = checked(
      ProviderResultSchema,
      await json("status", "providers.status", channelFlags)
    );
    assertProviderResult(status, "status", "Converged", fixture.homes, builtins);
    expect(status.targets.flatMap((target) => target.operations)).toEqual([]);
    expect(await assertInstalled(fixture.homes, builtins)).toEqual(installed);

    // Keep the guarded Git registration and the same homes across every transition.
    const { selector, pluginName, homes } = fixture;
    const { claude, install } = fixtureClaude(
      { fixture, claude: input.binaries.claude, signal: input.signal },
      homes.claude
    );
    const sibling = await install("unrelated-market", "1.0.0", "independent-only", "independent");
    await claude("plugin", "disable", sibling.selector, "--scope", "user");
    const registration = async (id: string) => {
      const rows = checked(
        ClaudeInventorySchema,
        JSON.parse(await claude("plugin", "list", "--json"))
      ).filter((row) => row.id === id);
      expect(rows).toHaveLength(1);
      const row = rows[0];
      if (!row?.installPath || row.scope !== "user")
        throw new Error("Expected one installed user plugin");
      return {
        enabled: row.enabled,
        version: row.version,
        root: row.installPath,
        tree: await snapshotFiles(row.installPath),
      };
    };
    const independent = await registration(sibling.selector);
    const local = await json("list", "providers.listLocal", ["--target", `claude=${homes.claude}`]);
    expect(local).toMatchObject({
      schemaVersion: 1,
      provider: "claude",
      scope: "local",
      remote: "not-checked",
      coverage: "complete",
      registrations: expect.arrayContaining([
        expect.objectContaining({
          name: "independent",
          marketplace: "unrelated-market",
          scope: "user",
          enabled: false,
          version: independent.version,
        }),
      ]),
    });
    expect(await registration(sibling.selector)).toEqual(independent);
    const data = join(homes.claude, "plugins", "data", selector.replace("@", "-"), "sentinel");
    await mkdir(dirname(data), { recursive: true });
    await writeFile(data, "fixture-data");
    const configure = execFileAsync(
      input.binaries.claude,
      ["plugin", "configure", selector, "--values-stdin", "--json"],
      {
        cwd: homes.claude,
        env: fixture.env,
        timeout: 15000,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
      }
    );
    configure.child.stdin?.end(JSON.stringify({ marker: "fixture-option" }));
    await configure;
    const preserved = async () => {
      const configuration = JSON.parse(await claude("plugin", "configure", selector, "--json"));
      expect(configuration.inputs?.marker === "fixture-option").toBe(true);
      expect((await readFile(data, "utf8")) === "fixture-data").toBe(true);
      expect(await registration(sibling.selector)).toEqual(independent);
    };
    await preserved();
    const member = fixture.pluginRoot + "/" + pluginName;
    const channelPath = ".habitat/agent-plugin-lifecycle/channels/current-main.json";
    const select = async (tag: string, version: string) => {
      for (const name of [".claude-plugin", ".codex-plugin"]) {
        const file = member + "/" + name + "/plugin.json";
        const manifest = JSON.parse(await readFile(join(fixture.workspaceRoot, file), "utf8"));
        await write(file, JSON.stringify({ ...manifest, version }) + "\n");
      }
      await git(["add", "--all"]);
      await git(["commit", "--allow-empty", "-m", tag]);
      await git(["tag", tag]);
      const next = await run("check", "governance.currentMainRecord", [
        "--mode",
        "current-main-record",
        "--current-main-body-json",
        JSON.stringify({
          ...channelBody,
          sourceRef: "refs/tags/" + tag,
          contentCommit: await git(["rev-parse", "HEAD^{commit}"]),
          contentTree: await git(["rev-parse", "HEAD^{tree}"]),
        }),
      ]);
      await write(channelPath, next);
      await git(["add", "--all"]);
      await git(["commit", "-m", "Select " + tag]);
      return next;
    };
    const refuse = async (prior: string, reason: string) => {
      const before = await inventory(homes);
      const original = await registration(selector);
      for (const flags of [["--dry-run"], []]) {
        const refusal = await json("sync", "providers.sync", [...channelFlags, ...flags], 1);
        expect(refusal).toMatchObject({
          classification: "Failed",
          issues: expect.arrayContaining([
            expect.objectContaining({
              code: "CapabilityMissing",
              detail: expect.stringContaining(reason),
            }),
          ]),
        });
        expect(JSON.stringify(refusal)).toContain(selector);
        expect(await inventory(homes)).toEqual(before);
        expect(await registration(selector)).toEqual(original);
        await preserved();
      }
      // The refused selection never became the authorized predecessor.
      await write(channelPath, prior);
      await git(["add", channelPath]);
      await git(["commit", "-m", "Keep the prior approved selection"]);
    };
    const apply = async (version: string, changed: boolean) => {
      const preview = await json("sync", "providers.sync", [...channelFlags, "--dry-run"]);
      expect(preview).toMatchObject({
        classification: "Planned",
        targets: expect.arrayContaining([
          expect.objectContaining({
            target: { provider: "claude", home: homes.claude },
            plannedSteps: expect.arrayContaining([
              expect.objectContaining({ kind: "guard-marketplace-refresh" }),
              ...(changed
                ? [
                    expect.objectContaining({ action: "plugin-update", selector }),
                    expect.objectContaining({ kind: "verify-member", selector }),
                  ]
                : []),
            ]),
          }),
        ]),
      });
      const applied = checked(
        ProviderResultSchema,
        await json("sync", "providers.sync", channelFlags)
      );
      expect(applied.targets.find((t) => t.target.provider === "claude")?.operations).toEqual([
        { kind: "marketplace-added", identity: fixture.marketplaceIdentity },
        ...(changed ? [{ kind: "plugin-updated", selector }] : []),
      ]);
      const current = await registration(selector);
      expect(current.version).toBe(version);
      expect(current.enabled).toBe(true);
      // Claude can leave an empty lock directory at the installed root after it exits.
      const payload = [...current.tree];
      const marker = payload.findIndex((entry) => Array.isArray(entry) && entry[0] === ".in_use");
      if (marker !== -1) {
        const lockDirectory = join(current.root, ".in_use");
        expect((await lstat(lockDirectory)).isDirectory()).toBe(true);
        // snapshotFiles skips .git, so check the directory itself for any entries.
        expect(await readdir(lockDirectory)).toEqual([]);
        expect(payload.splice(marker, 1)).toEqual([[".in_use", []]]);
      }
      expect(payload).toEqual(await snapshotFiles(join(fixture.workspaceRoot, member)));
      await preserved();
      const repeat = checked(
        ProviderResultSchema,
        await json("sync", "providers.sync", channelFlags)
      );
      expect(repeat.classification).toBe("Converged");
      expect(repeat.targets.flatMap((t) => t.operations)).toEqual([]);
    };
    await git(["rm", member + "/skills/fixture/retired.md"]);
    await select("native-fixture-equal", "0.0.1");
    await refuse(record, "fresh");
    await select("native-fixture-v2", "0.0.2");
    await apply("0.0.2", true);
    const prior = await select("native-fixture-ref", "0.0.2");
    await apply("0.0.2", false);
    await write(member + "/skills/fixture/retired.md", "A different rollback payload.\n");
    await select("native-fixture-reused", "0.0.1");
    await refuse(prior, "occupied");
    await select("native-fixture-v3", "0.0.3");
    await apply("0.0.3", true);

    // Use the same synthetic cwd as the provider so the project registration is visible.
    await claude("plugin", "install", selector, "--scope", "project");
    const scopedRegistrations = async () =>
      checked(ClaudeInventorySchema, JSON.parse(await claude("plugin", "list", "--json")))
        .filter((row) => row.id === selector)
        .sort((a, b) => a.scope.localeCompare(b.scope));
    const scoped = await scopedRegistrations();
    expect(scoped.map((row) => row.scope)).toEqual(["project", "user"]);
    await select("native-fixture-scope", "0.0.4");
    const beforeScopeRefusal = await inventory(homes);
    const marketBeforeScopeRefusal = await claude("plugin", "marketplace", "list", "--json");
    for (const flags of [["--dry-run"], []]) {
      const refused = checked(
        ProviderResultSchema,
        await json("sync", "providers.sync", [...channelFlags, ...flags], 1)
      );
      expect(refused.classification).toBe("Failed");
      expect(refused.issues).toContainEqual(
        expect.objectContaining({
          code: "TargetUnavailable",
          detail: expect.stringContaining("duplicate identities for " + selector),
        })
      );
      expect(refused.targets.flatMap((target) => target.operations)).toEqual([]);
      expect(await scopedRegistrations()).toEqual(scoped);
      expect(await claude("plugin", "marketplace", "list", "--json")).toBe(
        marketBeforeScopeRefusal
      );
      expect(await inventory(homes)).toEqual(beforeScopeRefusal);
      expect(await registration(sibling.selector)).toEqual(independent);
      expect(await readFile(data, "utf8")).toBe("fixture-data");
    }

    const beforeVendor = await snapshotFiles(fixture.workspaceRoot);
    const gitTrace = join(fixture.root, "vendor-git-trace.jsonl");
    env.GIT_TRACE2_EVENT = gitTrace;
    const vendor = await json(
      "vendors:update",
      "vendors.update",
      [
        ...locatorFlags,
        "--content-authority",
        fixture.contentAuthority,
        "--remote-url",
        fixture.remoteUrl,
        "--ref",
        fixture.refName,
        "--source-commit",
        await git(["rev-parse", "HEAD^{commit}"]),
        "--source-tree",
        await git(["rev-parse", "HEAD^{tree}"]),
        "--release-input",
        fixture.releaseInputPath,
        "--source",
        "not-declared",
      ],
      1
    );
    expect(vendor).toEqual({
      kind: "Rejected",
      sourceIds: ["not-declared"],
      issues: [
        {
          code: "UndeclaredSource",
          sourceId: "not-declared",
          detail: "Vendor source not-declared is absent from the canonical release input.",
        },
      ],
    });
    expect(await snapshotFiles(fixture.workspaceRoot)).toEqual(beforeVendor);
    const nativeGit = (await readFile(gitTrace, "utf8"))
      .trim()
      .split("\n")
      .map((line) =>
        checked(
          Type.Object({ event: Type.String(), argv: Type.Optional(Type.Array(Type.String())) }),
          JSON.parse(line)
        )
      )
      .filter((event) => event.event === "start");
    expect(nativeGit.length).toBeGreaterThan(0);
    expect(nativeGit.flatMap((event) => event.argv ?? [])).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^(?:fetch|ls-remote|clone|push)$/)])
    );
    expect(await git(["status", "--porcelain"])).toBe("");
    expect(receipts.map((receipt) => receipt.command)).toEqual(
      expect.arrayContaining([
        "check",
        "list",
        "package",
        "status",
        "sync",
        "test",
        "vendors:update",
      ])
    );
    return Object.freeze({ receipts: Object.freeze(receipts), processInstances: instances.size });
  } finally {
    await telemetry.close();
  }
}

function fixtureClaude(
  input: { fixture: AgentPluginNativeFixture; claude: string; signal?: AbortSignal },
  home: string
) {
  const { fixture } = input;
  const claude = async (...args: string[]) => {
    input.signal?.throwIfAborted();
    const result = await execFileAsync(input.claude, args, {
      cwd: home,
      env: { ...fixture.env, CLAUDE_CONFIG_DIR: home },
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
      killSignal: "SIGKILL",
    });
    input.signal?.throwIfAborted();
    return result.stdout;
  };
  const install = async (
    identity: string,
    version: string,
    skill: string,
    name = fixture.pluginName
  ) => {
    const source = join(home, identity);
    const selector = `${name}@${identity}`;
    const description = "Inert Claude registration fixture";
    const files = {
      ".claude-plugin/marketplace.json": JSON.stringify({
        name: identity,
        owner: { name: "Habitat Native Fixture" },
        plugins: [{ name, source: "./plugin", description }],
      }),
      "plugin/.claude-plugin/plugin.json": JSON.stringify({
        name,
        version,
        description,
      }),
      [`plugin/skills/${skill}/SKILL.md`]: `---\nname: ${skill}\ndescription: ${description}.\n---\n\nReturn the fixture marker.\n`,
    };
    for (const [name, bytes] of Object.entries(files)) {
      input.signal?.throwIfAborted();
      const path = join(source, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    }
    await claude("plugin", "marketplace", "add", source, "--scope", "user");
    await claude("plugin", "install", selector, "--scope", "user");
    return { selector, source, version, skill };
  };
  return { claude, install };
}

async function verifyClaudeRegistrationPreview(input: {
  readonly fixture: AgentPluginNativeFixture;
  readonly builtins: ClaudeInventory;
  readonly claude: string;
  readonly signal?: AbortSignal;
  readonly preview: (home: string) => Promise<unknown>;
}) {
  const { fixture } = input;
  const home = join(fixture.disposableRoot, "claude-registration-preview");
  await mkdir(home, { mode: 0o700 });
  const { claude, install } = fixtureClaude(input, home);
  const incumbent = await install("foreign-incumbent", "3.1.4", "incumbent-only");
  const independent = await install("foreign-independent", "2.7.1", "independent-only");
  await claude("plugin", "disable", independent.selector, "--scope", "user");
  const inventory = async () =>
    checked(ClaudeInventorySchema, JSON.parse(await claude("plugin", "list", "--json")));
  const installed = await inventory();
  expect(
    installed.filter(({ id }) => id !== incumbent.selector && id !== independent.selector)
  ).toEqual(input.builtins);
  expect(installed).toHaveLength(input.builtins.length + 2);
  const aliased = installed.find(({ id }) => id === incumbent.selector);
  if (aliased === undefined) {
    throw new Error(`Missing Claude fixture selector ${incumbent.selector}`);
  }
  const runtimePath = aliased.readFromFolder ?? aliased.installPath;
  if (typeof runtimePath !== "string" || !isAbsolute(runtimePath)) {
    throw new Error("Claude did not report an absolute runtime path for the incumbent.");
  }
  const runtimeRoot = await realpath(runtimePath);
  const pathFromHome = relative(home, runtimeRoot);
  if (!pathFromHome || isAbsolute(pathFromHome) || pathFromHome.split(sep)[0] === "..") {
    throw new Error("Claude fixture runtime root escaped the disposable home.");
  }
  const runtimeFile = join(runtimeRoot, "skills", incumbent.skill, "SKILL.md");
  const sourceFile = join(fixture.disposableRoot, "aliased-incumbent-skill.md");
  expect(await realpath(runtimeFile)).toBe(runtimeFile);
  await rename(runtimeFile, sourceFile);
  await symlink(sourceFile, runtimeFile);

  const before = await inventory();
  expect(before).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: incumbent.selector,
        scope: "user",
        enabled: true,
        version: incumbent.version,
      }),
      expect.objectContaining({
        id: independent.selector,
        scope: "user",
        enabled: false,
        version: independent.version,
      }),
    ])
  );
  expect(before.some(({ id }) => id === fixture.selector)).toBe(false);
  const registrationState = () =>
    Promise.all(
      ["settings.json", "plugins/known_marketplaces.json", "plugins/installed_plugins.json"].map(
        async (name) => {
          const path = join(home, name);
          const [bytes, info] = await Promise.all([readFile(path), lstat(path, { bigint: true })]);
          return { bytes, inode: info.ino, modified: info.mtimeNs, changed: info.ctimeNs };
        }
      )
    );
  const registrationBefore = await registrationState();
  const preview = await input.preview(home);
  expect(await registrationState()).toEqual(registrationBefore);
  expect(await readlink(runtimeFile)).toBe(sourceFile);
  expect(await inventory()).toEqual(before);

  expect(preview).toMatchObject({
    operation: "sync",
    dryRun: true,
    classification: "Planned",
    managedOperationCount: 3,
    targets: [
      {
        target: { provider: "claude", home },
        classification: "Planned",
        operations: [],
      },
    ],
  });
  expect(preview).toHaveProperty("targets.0.plannedSteps", [
    {
      kind: "command",
      action: "marketplace-add",
      condition: "Always",
      identity: fixture.marketplaceIdentity,
    },
    {
      kind: "command",
      action: "plugin-install",
      condition: "IfMissing",
      selector: fixture.selector,
    },
    {
      kind: "command",
      action: "plugin-enable",
      condition: "IfPluginNotEnabled",
      selector: fixture.selector,
    },
    { kind: "verify-member", selector: fixture.selector },
    {
      kind: "retire-omitted",
      identity: fixture.marketplaceIdentity,
      lastInstallWarning: expect.stringContaining("last Claude installation"),
      observedPluginSelectors: [],
      observedMcpNames: [],
    },
  ]);
  const result = checked(ProviderResultSchema, preview);
  const registrations = result.targets[0]!.facts.filter(({ kind }) => kind === "plugin-installed");
  expect(registrations.map(({ subject }) => subject).sort()).toEqual(
    before.map(({ id }) => id).sort()
  );
  for (const [registration, enabled, runtime] of [
    [incumbent, "yes", "incomplete"],
    [independent, "no", "observed"],
  ] as const) {
    const fact = registrations.find(({ subject }) => subject === registration.selector)!;
    expect(fact.detail).toContain("Claude registration. Scope: user. Installed: yes.");
    expect(fact.detail).toContain(`Enabled: ${enabled}. Version: ${registration.version}.`);
    expect(fact.detail).toContain(`Observed marketplace source: ${registration.source}.`);
    expect(fact.detail).toContain(`Runtime declaration evidence: ${runtime}.`);
  }
}

const pluginFiles = [
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  "skills/fixture/SKILL.md",
  "skills/fixture/retired.md",
];

function checked<const Schema extends TSchema>(schema: Schema, value: unknown): Static<Schema> {
  Value.Assert(schema, value);
  return value;
}

function assertProviderResult(
  result: ProviderResult,
  operation: string,
  classification: string,
  homes: Readonly<{ codex: string; claude: string }>,
  builtins: ClaudeInventory,
  expectedOperations: readonly unknown[] = []
) {
  expect(result.operation).toBe(operation);
  expect(result.classification, JSON.stringify(result)).toBe(classification);
  const unseen = builtins
    .filter(
      ({ enabled, installPath, readFromFolder }) => enabled && !installPath && !readFromFolder
    )
    .map(({ id }) => id)
    .sort();
  const claudeIssues = [
    ...(unseen.length === 0
      ? []
      : [
          {
            code: "RuntimeCapabilityUnobserved",
            detail: expect.stringContaining(
              `for ${unseen.length} registrations. Installed plugin root is unknown`
            ),
          },
        ]),
    {
      code: "RuntimeCapabilityUnobserved",
      detail: expect.stringContaining("limited to the provider-home view"),
    },
    {
      code: "RuntimeCapabilityUnobserved",
      pluginId: "fixture-skill",
      detail:
        "Selected fixture-skill@habitat-native-fixture runtime visibility: " +
        "Unobserved manifest field in .claude-plugin/plugin.json#userConfig.",
    },
  ];
  expect(result.issues).toEqual(claudeIssues);
  expect(result.targets.map((target) => target.target)).toEqual([
    { provider: "claude", home: homes.claude },
    { provider: "codex", home: homes.codex },
  ]);
  for (const target of result.targets) {
    expect(target.classification).toBe(classification);
    const isClaude = target.target.provider === "claude";
    expect(target.issues).toEqual(isClaude ? claudeIssues : []);
    if (isClaude && unseen.length > 0) {
      expect(target.facts).toContainEqual(
        expect.objectContaining({
          kind: "runtime-visibility",
          selectors: unseen,
          additionalCount: 0,
        })
      );
    }
    expect(target.facts.map((fact) => fact.kind)).toEqual(
      expect.arrayContaining(["marketplace-source", "plugin-installed", "plugin-file"])
    );
    expect(target.operations).toEqual(expectedOperations);
  }
}

/** Ignores Git's observation lock/stat cache, not any versioned or untracked content. */
async function snapshotFiles(root: string): Promise<readonly unknown[]> {
  const output: unknown[] = [];
  for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name)
  )) {
    if (entry.name === ".git") continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) output.push([entry.name, await snapshotFiles(path)]);
    else
      output.push([
        entry.name,
        (await lstat(path)).mode & 0o777,
        createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
      ]);
  }
  return output;
}
