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
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { expect } from "vitest";
import {
  type AgentPluginNativeFixture,
  createAgentPluginNativeFixture,
} from "./agent-plugin-native-fixture";
import { runAgentPluginCommand } from "./agent-plugin-telemetry-matrix";

const execFileAsync = promisify(execFile);
const encoder = new TextEncoder();

const NativeDiscoveryResult = Type.Object({
  data: Type.Array(
    Type.Object({
      cwd: Type.String(),
      skills: Type.Array(
        Type.Object({
          name: Type.String(),
          path: Type.String(),
          scope: Type.String(),
          pluginId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
          enabled: Type.Boolean(),
        })
      ),
      errors: Type.Array(Type.Unknown()),
    })
  ),
});

const RpcMessage = Type.Object({
  id: Type.Optional(Type.Number()),
  result: Type.Optional(Type.Unknown()),
  error: Type.Optional(Type.Unknown()),
});

type Preview = (code: number, observation?: Uint8Array) => Promise<unknown>;
type NativeObservation = Awaited<ReturnType<typeof captureSkills>>;

/** Qualifies preview through the installed CLI and a governed, Codex-only fixture. */
export async function verifyInstalledCodexSkillPreview(input: {
  readonly cliRoot: string;
  readonly root: string;
  readonly codex: string;
  readonly git: string;
  readonly signal: AbortSignal;
}) {
  const fixture = await createAgentPluginNativeFixture(
    input.root,
    { git: input.git, codex: input.codex },
    input.signal
  );
  const { workspaceRoot: cwd, env } = fixture;
  const run = async (args: readonly string[], code = 0, stdin?: Uint8Array) => {
    const result = await runAgentPluginCommand({
      cliRoot: input.cliRoot,
      cwd,
      env: { ...env, HABITAT_AGENT_PLUGIN_SYNC_APPLY_PREFLIGHT: "1" },
      args: ["agent", "plugins", ...args],
      stdin,
      signal: input.signal,
      timeoutMs: 90_000,
    });
    expect(result.code, `${args.join(" ")}\n${result.stdout}\n${result.stderr}`).toBe(code);
    expect(result.stderr).toBe("");
    return result.stdout;
  };
  const git = async (...args: string[]) => {
    input.signal.throwIfAborted();
    const result = await execFileAsync(input.git, args, {
      cwd,
      env,
      encoding: "utf8",
      timeout: 10_000,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
    });
    input.signal.throwIfAborted();
    return result.stdout.trim();
  };
  const write = async (relativePath: string, text: string) => {
    const path = join(cwd, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  };
  const locate = [
    "--content-workspace",
    cwd,
    "--repository-identity",
    fixture.expectedRepositoryIdentity,
  ];
  const releaseInput = {
    schemaVersion: 1,
    contentAuthority: fixture.contentAuthority,
    members: [{ kind: "agent-plugin", pluginId: fixture.pluginName, vendor: [], curation: [] }],
    ownershipClaims: [],
    locks: [],
    qualityPolicies: [],
  };
  await write(
    fixture.releaseInputPath,
    await run(
      ["check", "--mode", "release-input-record"],
      0,
      encoder.encode(JSON.stringify(releaseInput))
    )
  );
  await git("add", "--all");
  const refreshed: unknown = JSON.parse(
    await run([
      "check",
      "--json",
      "--mode",
      "release-input-refresh",
      ...locate,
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
      "--member",
      fixture.pluginName,
    ])
  );
  Value.Assert(
    Type.Object({
      result: Type.Object({ envelopeText: Type.String(), releaseInputDigest: Type.String() }),
    }),
    refreshed
  );
  await write(fixture.releaseInputPath, refreshed.result.envelopeText);
  await git("add", "--all");
  await git("commit", "-m", "Review Codex skill preview release input");
  const contentCommit = await git("rev-parse", "HEAD^{commit}");
  const contentTree = await git("rev-parse", "HEAD^{tree}");
  const tag = "codex-skill-preview-fixture-v1";
  await git("tag", tag, contentCommit);
  const channel = {
    schemaVersion: 3,
    channel: "current-main",
    contentAuthority: fixture.contentAuthority,
    sourceRepositoryIdentity: fixture.expectedRepositoryIdentity,
    sourceRepositoryUrl: fixture.repositoryUrl,
    sourceRef: `refs/tags/${tag}`,
    contentCommit,
    contentTree,
    releaseInputDigest: refreshed.result.releaseInputDigest,
  };
  await write(
    ".habitat/agent-plugin-lifecycle/channels/current-main.json",
    await run([
      "check",
      "--mode",
      "current-main-record",
      "--current-main-body-json",
      JSON.stringify(channel),
    ])
  );
  await git("add", "--all");
  await git("commit", "-m", "Review Codex skill preview channel selection");

  const sync = [
    "sync",
    "--json",
    "--channel",
    "current-main",
    ...locate,
    "--target",
    `codex=${fixture.homes.codex}`,
  ];
  const initial: unknown = JSON.parse(await run(sync));
  Value.Assert(
    Type.Object({
      result: Type.Object({ selection: Type.Object({ selectionPin: Type.String() }) }),
    }),
    initial
  );
  const pin = initial.result.selection.selectionPin;
  expect(initial).toMatchObject({
    result: {
      classification: "Changed",
      targets: [
        {
          operations: [
            { kind: "marketplace-added", identity: fixture.marketplaceIdentity },
            { kind: "plugin-installed", selector: fixture.selector },
          ],
        },
      ],
    },
  });

  await verifyCodexSkillPreview({
    fixture,
    codex: input.codex,
    signal: input.signal,
    preview: async (code, observation) => {
      const flags = observation === undefined ? [] : ["--codex-skills-observation-stdin"];
      return JSON.parse(
        await run([...sync, "--selection-pin", pin, "--dry-run", ...flags], code, observation)
      ).result;
    },
  });
}

async function verifyCodexSkillPreview(input: {
  readonly fixture: AgentPluginNativeFixture;
  readonly codex: string;
  readonly preview: Preview;
  readonly signal?: AbortSignal;
}) {
  const { fixture } = input;
  const home = fixture.homes.codex;
  const userHome = fixture.env.HOME!;
  const qualifiedName = `${fixture.pluginName}:fixture`;
  const managedPath = join(
    home,
    "plugins/cache",
    fixture.marketplaceIdentity,
    fixture.pluginName,
    "0.0.1/skills/fixture/SKILL.md"
  );
  const looseDirectory = join(userHome, ".agents/skills/loose-fixture");
  const loosePath = join(looseDirectory, "SKILL.md");
  const history = join(fixture.root, "synthetic-skill-history");
  const parked = join(history, "retired-fixture");
  const recorded = join(history, "install-record.json");
  const historicalBytes = skillBytes(qualifiedName, "Recorded historical fixture");
  const managed = nativeEntry(managedPath, fixture.selector);
  const loose = nativeEntry(loosePath, null);

  function nativeEntry(path: string, pluginId: string | null) {
    return {
      name: qualifiedName,
      path,
      scope: "user",
      pluginId,
      enabled: true,
    };
  }

  async function preview(
    status: "Unavailable" | "Insufficient" | "Overlap" | "NoOverlap",
    classification: "Incomplete" | "Overlap" | "Converged",
    observation?: NativeObservation
  ) {
    const before = await Promise.all([snapshot(home), snapshot(userHome)]);
    const bytes = observation && encoder.encode(JSON.stringify(observation));
    const result = await input.preview(classification === "Converged" ? 0 : 1, bytes);
    expect(await Promise.all([snapshot(home), snapshot(userHome)])).toEqual(before);
    expect(result).toMatchObject({
      operation: "sync",
      dryRun: true,
      classification,
      managedOperationCount: 0,
      targets: [
        {
          target: { provider: "codex", home },
          operations: [],
          plannedSteps: [],
          readOnlyCodexInventory: true,
          codexSkillDiscovery: { status },
        },
      ],
    });
    return result;
  }

  async function capture(expected: readonly ReturnType<typeof nativeEntry>[]) {
    input.signal?.throwIfAborted();
    const discovery = await captureSkills(input.codex, fixture, input.signal);
    expect(discovery.result.data).toHaveLength(1);
    const row = discovery.result.data[0]!;
    expect(row.cwd).toBe(fixture.workspaceRoot);
    expect(row.errors).toEqual([]);
    const matching = row.skills.filter((skill) => skill.name === qualifiedName);
    expect(matching).toHaveLength(expected.length);
    for (const entry of expected) {
      expect(matching).toContainEqual(expect.objectContaining(entry));
      expect(await realpath(entry.path)).toBe(entry.path);
    }
    return discovery;
  }

  async function previewOverlap(observation: NativeObservation) {
    const result = await preview("Overlap", "Overlap", observation);
    expect(result).toHaveProperty("targets.0.codexSkillDiscovery.overlaps", [
      { qualifiedName, managed: [managed], loose: [loose], looseProvenance: "Unverified" },
    ]);
  }

  await mkdir(history, { mode: 0o700 });
  await writeFile(
    recorded,
    JSON.stringify({
      installedPath: relative(fixture.root, loosePath),
      sha256: digest(historicalBytes),
    })
  );
  await mkdir(looseDirectory, { recursive: true, mode: 0o700 });
  await writeFile(loosePath, skillBytes(qualifiedName, "Independent fixture"));
  expect(digest(await readFile(loosePath))).not.toBe(digest(historicalBytes));

  const unavailable = await preview("Unavailable", "Incomplete");
  expect(unavailable).toHaveProperty("targets.0.codexSkillDiscovery.reason", "ObservationMissing");
  const independent = await capture([managed, loose]);
  await previewOverlap(independent);
  const insufficient = await preview("Insufficient", "Incomplete", {
    ...independent,
    result: { data: [] },
  });
  expect(insufficient).toHaveProperty(
    "targets.0.codexSkillDiscovery.reason",
    "NativeDiscoveryIncomplete"
  );

  // The synthetic receipt predates the observed file and covers its exact path and bytes.
  await writeFile(loosePath, historicalBytes);
  const receipt: unknown = JSON.parse(await readFile(recorded, "utf8"));
  expect(receipt).toEqual({
    installedPath: relative(fixture.root, await realpath(loosePath)),
    sha256: digest(await readFile(loosePath)),
  });
  await previewOverlap(await capture([managed, loose]));

  // Relocation is an independent, reversible fixture action.
  await rename(looseDirectory, parked);
  try {
    await expect(lstat(loosePath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(parked, "SKILL.md"))).toEqual(historicalBytes);
    const managedBytes = await readFile(managedPath);
    const retired = await preview("NoOverlap", "Converged", await capture([managed]));
    expect(retired).toHaveProperty("targets.0.codexSkillDiscovery.overlaps", []);
    expect(retired).toHaveProperty("targets.0.codexSkillDiscovery.pluginEntries", [managed]);
    expect(await readFile(managedPath)).toEqual(managedBytes);
  } finally {
    await rename(parked, looseDirectory);
  }
}

async function captureSkills(
  codex: string,
  fixture: AgentPluginNativeFixture,
  signal: AbortSignal | undefined
) {
  const options = {
    cwd: fixture.workspaceRoot,
    env: {
      ...fixture.env,
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      OPENAI_BASE_URL: "http://127.0.0.1:9",
    },
    encoding: "utf8" as const,
    timeout: 15_000,
    maxBuffer: 2_097_152,
    killSignal: "SIGKILL" as const,
    signal,
  };
  const versionOutput = await new Promise<string>((resolve, reject) => {
    execFile(codex, ["--version"], options, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
  const codexVersion = /^codex-cli (\S+)$/.exec(versionOutput)?.[1];
  if (!codexVersion) throw new Error(`Unrecognized Codex version: ${versionOutput}`);

  let settle!: (error: Error | null) => void;
  const settled = new Promise<Error | null>((resolve) => {
    settle = resolve;
  });
  const child = execFile(codex, ["app-server", "--listen", "stdio://"], options, settle);
  if (!child.stdin || !child.stdout) throw new Error("Codex stdio pipes are unavailable.");
  const stdin = child.stdin;
  stdin.on("error", () => {
    // Await the native completion error after broken-pipe or abort.
  });
  const lines = createInterface({ input: child.stdout });
  const pending = lines[Symbol.asyncIterator]();
  const send = (method: string, params: object, id?: number) => {
    stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  };
  const receive = async (id: number) => {
    for (;;) {
      const line = await pending.next();
      if (line.done) throw new Error(`Codex closed before replying to request ${id}.`);
      const message: unknown = JSON.parse(line.value);
      if (!Value.Check(RpcMessage, message) || message.id !== id) continue;
      if (message.error !== undefined)
        throw new Error(`Codex request ${id} failed: ${JSON.stringify(message.error)}`);
      return message.result;
    }
  };
  let observation;
  let exitError: Error | null;
  try {
    send("initialize", { clientInfo: { name: "habitat-preview-fixture", version: "1.0.0" } }, 1);
    await receive(1);
    send("initialized", {});
    send("skills/list", { cwds: [fixture.workspaceRoot], forceReload: true }, 2);
    const result = await receive(2);
    Value.Assert(NativeDiscoveryResult, result);
    observation = {
      source: "codex.skills/list",
      host: hostname(),
      userHome: fixture.env.HOME,
      codexHome: fixture.homes.codex,
      cwd: fixture.workspaceRoot,
      codexVersion,
      forceReload: true,
      observedAtMs: Date.now(),
      result,
    };
  } finally {
    stdin.end();
    exitError = await settled;
    lines.close();
  }
  if (exitError) throw exitError;
  return observation;
}

function skillBytes(name: string, marker: string) {
  return Buffer.from(`---\nname: ${name}\ndescription: ${marker}.\n---\n\n${marker}.\n`);
}

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function snapshot(path: string): Promise<unknown> {
  const info = await lstat(path, { bigint: true });
  const attributes = [info.mode, info.mtimeNs, info.ctimeNs];
  if (info.isSymbolicLink()) return [...attributes, await readlink(path)];
  if (info.isFile()) return [...attributes, digest(await readFile(path))];
  if (!info.isDirectory()) throw new Error(`Unexpected fixture path type: ${path}`);
  const entries = (await readdir(path)).sort();
  return [
    ...attributes,
    await Promise.all(entries.map(async (name) => [name, await snapshot(join(path, name))])),
  ];
}
