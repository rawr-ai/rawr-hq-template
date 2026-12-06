import type { ChildProcessResource } from "@habitat-ai/resource-child-process";
import { Effect, Stream } from "effect";
import type { ChildProcess } from "effect/process";
import { describe, expect, it } from "vitest";
import type { Client } from "../../../../src/client";
import type {
  ProviderStatusResult,
  ProviderSyncRequest,
  ProviderSyncResult,
  ProviderTarget,
} from "../../../../src/service/modules/providers/model/dto/provider-lifecycle";
import {
  buildRemoteCliCommand,
  buildSshCommandArgs,
} from "../../../../src/service/modules/providers/model/policy/remote-ssh";
import { selectedContentPin } from "../../../../src/service/modules/providers/model/policy/selected-content";
import {
  channelRequest,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  selectedContent,
} from "../../../support/modules/providers/fixture";
import { testInvocation } from "../../../support/service/client";

const encoder = new TextEncoder();

interface RecordedSshSpawn {
  readonly command: string;
  readonly args: readonly string[];
  readonly destination: string;
  readonly port?: number;
  readonly remoteCommand: string;
  readonly remoteArgv: readonly string[];
  readonly subcommand: "status" | "sync";
  readonly dryRun: boolean;
}

type RemoteSpawnResponse = Readonly<{
  exitCode: number;
  stdout?: string;
  stderr?: string;
  spawnError?: Error;
}>;

/** Parses POSIX single-quoted command strings produced by buildRemoteCliCommand. */
function parsePosixShellWords(commandLine: string): readonly string[] {
  const words: string[] = [];
  let current = "";
  let inSingle = false;
  let tokenStarted = false;
  for (let index = 0; index < commandLine.length; index += 1) {
    const ch = commandLine[index]!;
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      tokenStarted = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (tokenStarted) {
        words.push(current);
        current = "";
        tokenStarted = false;
      }
      continue;
    }
    if (ch === "\\" && index + 1 < commandLine.length) {
      index += 1;
      current += commandLine[index]!;
      tokenStarted = true;
      continue;
    }
    current += ch;
    tokenStarted = true;
  }
  if (inSingle) throw new Error(`Unterminated single quote in remote command: ${commandLine}`);
  if (tokenStarted) words.push(current);
  return words;
}

function exitCodeForResult(
  operation: "providers.status" | "providers.sync",
  result: ProviderStatusResult | ProviderSyncResult
): 0 | 1 | 2 {
  if (operation === "providers.status") {
    return result.classification === "Blocked" && result.selection === null
      ? 2
      : result.classification === "Converged"
        ? 0
        : 1;
  }
  return result.classification === "Blocked"
    ? 2
    : result.classification === "Converged" ||
        result.classification === "Changed" ||
        result.classification === "Planned"
      ? 0
      : 1;
}

function makeFakeSshChildProcess(
  handler: (call: RecordedSshSpawn) => Promise<RemoteSpawnResponse>
): { readonly childProcess: ChildProcessResource; readonly calls: RecordedSshSpawn[] } {
  const calls: RecordedSshSpawn[] = [];
  const childProcess = {
    spawn(command: ChildProcess.Command) {
      if (command._tag !== "StandardCommand") {
        return Effect.die(new Error(`Unexpected non-standard command: ${command._tag}`));
      }
      const args = command.args.map((word) => (typeof word === "string" ? word : String(word)));
      const separator = args.indexOf("--");
      if (separator < 0 || args.length !== separator + 3) {
        return Effect.die(new Error(`Unexpected SSH argv shape: ${JSON.stringify(args)}`));
      }
      const portIndex = args.indexOf("-p");
      const port = portIndex >= 0 ? Number(args[portIndex + 1]) : undefined;
      const destination = args[separator + 1]!;
      const remoteCommand = args[separator + 2]!;
      const remoteArgv = parsePosixShellWords(remoteCommand);
      const subcommand = remoteArgv[3] as "status" | "sync";
      const record: RecordedSshSpawn = {
        command: command.command,
        args,
        destination,
        ...(port === undefined ? {} : { port }),
        remoteCommand,
        remoteArgv,
        subcommand,
        dryRun: remoteArgv.includes("--dry-run"),
      };
      calls.push(record);
      return Effect.promise(() => handler(record)).pipe(
        Effect.flatMap((response) => {
          if (response.spawnError !== undefined) {
            return Effect.fail(response.spawnError);
          }
          const stdoutBytes = encoder.encode(response.stdout ?? "");
          const stderrBytes = encoder.encode(response.stderr ?? "");
          return Effect.succeed({
            pid: 99_999,
            stdin: {} as never,
            stdout: stdoutBytes.byteLength === 0 ? Stream.empty : Stream.make(stdoutBytes),
            stderr: stderrBytes.byteLength === 0 ? Stream.empty : Stream.make(stderrBytes),
            all: Stream.empty,
            exitCode: Effect.succeed(response.exitCode),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: () => {},
          });
        })
      );
    },
  } as unknown as ChildProcessResource;
  return { childProcess, calls };
}

/** Dispatches a parsed remote `habitat agent plugins status|sync` argv onto a real in-memory client. */
async function executeRemoteClientCli(
  client: Client,
  remoteArgv: readonly string[]
): Promise<RemoteSpawnResponse> {
  expect(remoteArgv.slice(0, 3)).toEqual(["habitat", "agent", "plugins"]);
  const subcommand = remoteArgv[3];
  let contentWorkspace: string | undefined;
  let repositoryIdentity: string | undefined;
  let expectedSelectionPin: string | undefined;
  let dryRun = false;
  const targets: ProviderTarget[] = [];

  for (let index = 4; index < remoteArgv.length; index += 1) {
    const token = remoteArgv[index]!;
    if (token === "--json") continue;
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    const value = remoteArgv[++index]!;
    if (token === "--channel") {
      expect(value).toBe("current-main");
    } else if (token === "--content-workspace") {
      contentWorkspace = value;
    } else if (token === "--repository-identity") {
      repositoryIdentity = value;
    } else if (token === "--selection-pin") {
      expectedSelectionPin = value;
    } else if (token === "--target") {
      const eq = value.indexOf("=");
      const provider = value.slice(0, eq) as ProviderTarget["provider"];
      const home = value.slice(eq + 1);
      expect(home.startsWith("/")).toBe(true);
      expect(home.startsWith("ssh://")).toBe(false);
      targets.push({ provider, home });
    } else {
      throw new Error(`Unexpected remote CLI flag: ${token}`);
    }
  }

  const requestBase = {
    channel: "current-main" as const,
    locator: {
      workspacePath: contentWorkspace!,
      expectedRepositoryIdentity: repositoryIdentity!,
    },
    targets,
    ...(expectedSelectionPin === undefined ? {} : { expectedSelectionPin }),
  };

  if (subcommand === "status") {
    const result = await client.providers.status(requestBase, testInvocation);
    return {
      exitCode: exitCodeForResult("providers.status", result),
      stdout: `${JSON.stringify({ operation: "providers.status", result })}\n`,
    };
  }
  const result = await client.providers.sync(
    { ...requestBase, ...(dryRun ? { dryRun: true as const } : {}) },
    testInvocation
  );
  return {
    exitCode: exitCodeForResult("providers.sync", result),
    stdout: `${JSON.stringify({ operation: "providers.sync", result })}\n`,
  };
}

describe("multi-location SSH sync, selection pinning, and group admission (HAB-12)", () => {
  it("previews and converges the same home path across local and multiple SSH hosts with one pinned selection", async () => {
    const content = selectedContent();
    const sharedHome = "/Users/dev/.codex";
    const localSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const hostASession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const hostBSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const hostAClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([hostASession])
    ).client;
    const hostBClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([hostBSession])
    ).client;
    const remoteClients: Record<string, Client> = {
      "alpha-host": hostAClient,
      "beta-host": hostBClient,
    };

    const { childProcess, calls } = makeFakeSshChildProcess((call) =>
      executeRemoteClientCli(remoteClients[call.destination]!, call.remoteArgv)
    );
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([localSession]),
      { childProcess }
    );

    const targets: ProviderTarget[] = [
      {
        provider: "codex",
        home: sharedHome,
        location: {
          kind: "ssh",
          destination: "beta-host",
          port: 2222,
          contentWorkspace: "/srv/beta/rawr-hq",
        },
      },
      { provider: "codex", home: sharedHome },
      {
        provider: "codex",
        home: sharedHome,
        location: {
          kind: "ssh",
          destination: "alpha-host",
          contentWorkspace: "/srv/alpha/rawr-hq",
        },
      },
    ];

    const preview = await client.providers.sync(
      { ...channelRequest, targets, dryRun: true },
      testInvocation
    );
    expect("dryRun" in preview && preview.dryRun).toBe(true);
    expect(preview.classification).toBe("Planned");
    expect(preview.selection?.sourceRef).toBe("refs/tags/agent-plugins-v1");
    expect(preview.selection?.selectionPin).toBe(selectedContentPin(content));
    expect(preview.targets.map((entry) => entry.target.location?.destination ?? "local")).toEqual([
      "local",
      "alpha-host",
      "beta-host",
    ]);
    expect(preview.targets.every((entry) => entry.classification === "Planned")).toBe(true);
    expect(preview.targets.every((entry) => entry.operations.length === 0)).toBe(true);
    expect(localSession.mutationCalls()).toEqual([]);
    expect(hostASession.mutationCalls()).toEqual([]);
    expect(hostBSession.mutationCalls()).toEqual([]);
    expect(calls.every((call) => call.dryRun)).toBe(true);
    expect(calls.find((call) => call.destination === "beta-host")?.args).toContain("-p");
    expect(calls.find((call) => call.destination === "beta-host")?.args).toContain("2222");
    for (const call of calls) {
      expect(call.command).toBe("ssh");
      expect(call.args).toContain("BatchMode=yes");
      expect(call.args).toContain("ForwardAgent=no");
      expect(call.args).toContain("ClearAllForwardings=yes");
      expect(call.args).toContain("-T");
      expect(call.remoteArgv).toContain("--selection-pin");
      expect(call.remoteArgv).toContain(preview.selection!.selectionPin!);
    }

    const applied = await client.providers.sync(
      {
        ...channelRequest,
        targets,
        expectedSelectionPin: preview.selection!.selectionPin!,
      },
      testInvocation
    );
    expect("dryRun" in applied).toBe(false);
    expect(applied.classification).toBe("Changed");
    expect(applied.targets.map((entry) => entry.classification)).toEqual([
      "Changed",
      "Changed",
      "Changed",
    ]);
    expect(applied.targets.map((entry) => entry.target.home)).toEqual([
      sharedHome,
      sharedHome,
      sharedHome,
    ]);
    expect(applied.targets.map((entry) => entry.target.location?.destination ?? "local")).toEqual([
      "local",
      "alpha-host",
      "beta-host",
    ]);

    const localMutationsAfterApply = localSession.mutationCalls().length;
    const hostAMutationsAfterApply = hostASession.mutationCalls().length;
    const hostBMutationsAfterApply = hostBSession.mutationCalls().length;
    const rerun = await client.providers.sync(
      {
        ...channelRequest,
        targets,
        expectedSelectionPin: preview.selection!.selectionPin!,
      },
      testInvocation
    );
    expect(rerun.classification).toBe("Converged");
    expect(rerun.targets.every((entry) => entry.classification === "Converged")).toBe(true);
    expect(localSession.mutationCalls()).toHaveLength(localMutationsAfterApply);
    expect(hostASession.mutationCalls()).toHaveLength(hostAMutationsAfterApply);
    expect(hostBSession.mutationCalls()).toHaveLength(hostBMutationsAfterApply);

    const observedStatus = await client.providers.status(
      {
        ...channelRequest,
        targets,
        expectedSelectionPin: preview.selection!.selectionPin!,
      },
      testInvocation
    );
    expect(observedStatus.classification).toBe("Converged");
    expect(
      observedStatus.targets.map((entry) => entry.target.location?.destination ?? "local")
    ).toEqual(["local", "alpha-host", "beta-host"]);
  });

  it("rejects equal-content different-tag selection before any local or remote writes", async () => {
    const v1Content = selectedContent(["cognition"], {
      kind: "git",
      repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
      revision: "agent-plugins-v1",
      sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
    });
    const v2SameContent = selectedContent(["cognition"], {
      kind: "git",
      repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
      revision: "agent-plugins-v2",
      sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
    });
    expect(v1Content.sourceCommit).toBe(v2SameContent.sourceCommit);
    expect(v1Content.sourceTree).toBe(v2SameContent.sourceTree);
    expect(v1Content.releaseSetDigest).toBe(v2SameContent.releaseSetDigest);
    const v1Pin = selectedContentPin(v1Content)!;
    const v2Pin = selectedContentPin(v2SameContent)!;
    expect(v1Pin).not.toBe(v2Pin);

    const localSession = fakeNativeSession({
      target: channelRequest.targets[0],
      content: v2SameContent,
      marketplace: "absent",
    });
    const { childProcess, calls } = makeFakeSshChildProcess(async () => {
      throw new Error("SSH must not be invoked when local selection pin mismatches");
    });
    const { client } = createProviderLifecycleClient(
      v2SameContent,
      new FakeNativeProviders([localSession]),
      { childProcess }
    );

    const result = await client.providers.sync(
      {
        ...channelRequest,
        expectedSelectionPin: v1Pin,
        targets: [
          channelRequest.targets[0],
          {
            provider: "codex",
            home: "/Users/remote/.codex",
            location: {
              kind: "ssh",
              destination: "remote-a",
              contentWorkspace: "/srv/remote-a/rawr-hq",
            },
          },
        ],
      },
      testInvocation
    );

    expect(result.classification).toBe("Blocked");
    expect(result.selection?.sourceRef).toBe("refs/tags/agent-plugins-v2");
    expect(result.selection?.selectionPin).toBe(v2Pin);
    expect(result.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "SourceChanged" })])
    );
    expect(localSession.mutationCalls()).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("blocks all writes when a remote checkout has the same releaseSetDigest under a different tag", async () => {
    const v1Content = selectedContent(["cognition"], {
      kind: "git",
      repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
      revision: "agent-plugins-v1",
      sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
    });
    const v2SameContent = selectedContent(["cognition"], {
      kind: "git",
      repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
      revision: "agent-plugins-v2",
      sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
    });

    const localSession = fakeNativeSession({
      target: channelRequest.targets[0],
      content: v1Content,
      marketplace: "absent",
    });
    const remoteSession = fakeNativeSession({
      target: { provider: "codex", home: "/Users/remote/.codex" },
      content: v2SameContent,
      marketplace: "absent",
    });
    const remoteClient = createProviderLifecycleClient(
      v2SameContent,
      new FakeNativeProviders([remoteSession])
    ).client;
    const { childProcess } = makeFakeSshChildProcess((call) =>
      executeRemoteClientCli(remoteClient, call.remoteArgv)
    );
    const { client } = createProviderLifecycleClient(
      v1Content,
      new FakeNativeProviders([localSession]),
      { childProcess }
    );

    const result = await client.providers.sync(
      {
        ...channelRequest,
        targets: [
          channelRequest.targets[0],
          {
            provider: "codex",
            home: "/Users/remote/.codex",
            location: {
              kind: "ssh",
              destination: "stale-tag-host",
              contentWorkspace: "/srv/rawr-hq",
            },
          },
        ],
      },
      testInvocation
    );

    expect(result.classification).toBe("Blocked");
    expect(result.targets[1]?.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "SourceChanged" })])
    );
    expect(localSession.mutationCalls()).toEqual([]);
    expect(remoteSession.mutationCalls()).toEqual([]);
  });

  it("fails preflight and performs zero writes everywhere when an SSH destination is disconnected", async () => {
    const content = selectedContent();
    const localSession = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const healthySession = fakeNativeSession({
      target: { provider: "codex", home: "/Users/dev/.codex" },
      content,
      installed: ["cognition"],
    });
    const healthyClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([healthySession])
    ).client;
    const { childProcess, calls } = makeFakeSshChildProcess(async (call) => {
      if (call.destination === "offline-host") {
        return {
          exitCode: 255,
          stderr: "ssh: connect to host offline-host port 22: Operation timed out",
        };
      }
      return executeRemoteClientCli(healthyClient, call.remoteArgv);
    });
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([localSession]),
      { childProcess }
    );

    const result = await client.providers.sync(
      {
        ...channelRequest,
        targets: [
          channelRequest.targets[0],
          {
            provider: "codex",
            home: "/Users/dev/.codex",
            location: {
              kind: "ssh",
              destination: "healthy-host",
              contentWorkspace: "/srv/healthy/rawr-hq",
            },
          },
          {
            provider: "codex",
            home: "/Users/dev/.codex",
            location: {
              kind: "ssh",
              destination: "offline-host",
              contentWorkspace: "/srv/offline/rawr-hq",
            },
          },
        ],
      },
      testInvocation
    );

    expect(result.classification).toBe("Failed");
    expect(result.targets.map((entry) => entry.classification)).toEqual([
      "NotAttempted",
      "NotAttempted",
      "Failed",
    ]);
    expect(result.targets[2]?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "TargetUnavailable",
          detail: expect.stringContaining("offline-host"),
        }),
      ])
    );
    expect(localSession.mutationCalls()).toEqual([]);
    expect(healthySession.mutationCalls()).toEqual([]);
    expect(calls.every((call) => call.dryRun)).toBe(true);
  });

  it("re-observes initially converged remote locations in final preflight before the first write", async () => {
    const content = selectedContent();
    const localSession = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const convergedRemoteSession = fakeNativeSession({
      target: { provider: "codex", home: "/Users/dev/.codex" },
      content,
      installed: ["cognition"],
    });
    const collidingRemoteSession = fakeNativeSession({
      target: { provider: "codex", home: "/Users/dev/.codex" },
      content,
      marketplace: "unrelated",
    });
    const convergedClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([convergedRemoteSession])
    ).client;
    const collidingClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([collidingRemoteSession])
    ).client;

    let remotePreflightCount = 0;
    const { childProcess, calls } = makeFakeSshChildProcess(async (call) => {
      expect(call.dryRun).toBe(true);
      remotePreflightCount += 1;
      return executeRemoteClientCli(
        remotePreflightCount === 1 ? convergedClient : collidingClient,
        call.remoteArgv
      );
    });
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([localSession]),
      { childProcess }
    );

    const result = await client.providers.sync(
      {
        ...channelRequest,
        targets: [
          channelRequest.targets[0],
          {
            provider: "codex",
            home: "/Users/dev/.codex",
            location: {
              kind: "ssh",
              destination: "initially-converged-host",
              contentWorkspace: "/srv/rawr-hq",
            },
          },
        ],
      },
      testInvocation
    );

    expect(remotePreflightCount).toBe(2);
    expect(calls.every((call) => call.dryRun)).toBe(true);
    expect(result.classification).toBe("Blocked");
    expect(result.targets[1]?.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "MarketplaceCollision" })])
    );
    expect(localSession.mutationCalls()).toEqual([]);
    expect(convergedRemoteSession.mutationCalls()).toEqual([]);
    expect(collidingRemoteSession.mutationCalls()).toEqual([]);
  });

  it("reports Partial on remote apply failure with NotAttempted remaining hosts and converges on rerun", async () => {
    const content = selectedContent();
    const sharedHome = "/Users/dev/.codex";
    const localSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const hostASession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    hostASession.installFailure = "before";
    const hostBSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const hostAClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([hostASession])
    ).client;
    const hostBClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([hostBSession])
    ).client;
    const remoteClients: Record<string, Client> = {
      "host-a": hostAClient,
      "host-b": hostBClient,
    };

    const { childProcess, calls } = makeFakeSshChildProcess((call) =>
      executeRemoteClientCli(remoteClients[call.destination]!, call.remoteArgv)
    );
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([localSession]),
      { childProcess }
    );

    const request: ProviderSyncRequest = {
      ...channelRequest,
      expectedSelectionPin: selectedContentPin(content)!,
      targets: [
        { provider: "codex", home: sharedHome },
        {
          provider: "codex",
          home: sharedHome,
          location: { kind: "ssh", destination: "host-a", contentWorkspace: "/srv/a/rawr-hq" },
        },
        {
          provider: "codex",
          home: sharedHome,
          location: { kind: "ssh", destination: "host-b", contentWorkspace: "/srv/b/rawr-hq" },
        },
      ],
    };

    const partial = await client.providers.sync(request, testInvocation);
    expect(partial.classification).toBe("Partial");
    expect(partial.targets.map((entry) => entry.classification)).toEqual([
      "Changed",
      "Failed",
      "NotAttempted",
    ]);
    expect(partial.targets[1]?.operations).toEqual([
      { kind: "marketplace-added", identity: "rawr-hq" },
    ]);
    expect(calls.filter((call) => call.destination === "host-b" && !call.dryRun)).toHaveLength(0);
    expect(hostBSession.mutationCalls()).toEqual([]);

    hostASession.installFailure = null;
    const localMutationsBeforeRerun = localSession.mutationCalls().length;
    const recovered = await client.providers.sync(request, testInvocation);
    expect(recovered.classification).toBe("Changed");
    expect(recovered.targets.map((entry) => entry.classification)).toEqual([
      "Converged",
      "Changed",
      "Changed",
    ]);
    expect(localSession.mutationCalls()).toHaveLength(localMutationsBeforeRerun);

    const settled = await client.providers.sync(request, testInvocation);
    expect(settled.classification).toBe("Converged");
  });

  it("reports Uncertain when SSH drops mid-apply and skips later hosts until safe rerun", async () => {
    const content = selectedContent();
    const sharedHome = "/Users/dev/.codex";
    const localSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const hostASession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const hostBSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const hostAClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([hostASession])
    ).client;
    const hostBClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([hostBSession])
    ).client;
    let dropHostAApply = true;

    const { childProcess } = makeFakeSshChildProcess(async (call) => {
      if (call.destination === "host-a" && !call.dryRun && dropHostAApply) {
        return { exitCode: 255, stderr: "packet_write_wait: Broken pipe" };
      }
      return executeRemoteClientCli(
        call.destination === "host-a" ? hostAClient : hostBClient,
        call.remoteArgv
      );
    });
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([localSession]),
      { childProcess }
    );

    const request: ProviderSyncRequest = {
      ...channelRequest,
      expectedSelectionPin: selectedContentPin(content)!,
      targets: [
        { provider: "codex", home: sharedHome },
        {
          provider: "codex",
          home: sharedHome,
          location: { kind: "ssh", destination: "host-a", contentWorkspace: "/srv/a/rawr-hq" },
        },
        {
          provider: "codex",
          home: sharedHome,
          location: { kind: "ssh", destination: "host-b", contentWorkspace: "/srv/b/rawr-hq" },
        },
      ],
    };

    const uncertain = await client.providers.sync(request, testInvocation);
    expect(uncertain.classification).toBe("Uncertain");
    expect(uncertain.targets.map((entry) => entry.classification)).toEqual([
      "Changed",
      "Uncertain",
      "NotAttempted",
    ]);
    const hostAResult = uncertain.targets[1]!;
    expect(hostAResult.classification).toBe("Uncertain");
    if (hostAResult.classification === "Uncertain") {
      expect(hostAResult.attempted).toEqual({
        operation: { kind: "marketplace-added", identity: "rawr-hq" },
        commandPhase: "started",
      });
    }
    expect(hostBSession.mutationCalls()).toEqual([]);

    dropHostAApply = false;
    const rerun = await client.providers.sync(request, testInvocation);
    expect(rerun.classification).toBe("Changed");
    expect(rerun.targets.map((entry) => entry.classification)).toEqual([
      "Converged",
      "Changed",
      "Changed",
    ]);
  });

  it("safely quotes remote workspaces and homes containing spaces or shell metacharacters", () => {
    const content = selectedContent();
    const pin = selectedContentPin(content)!;
    const remoteCommand = buildRemoteCliCommand({
      subcommand: "sync",
      contentWorkspace: "/Users/Jane's Box/rawr $HOME $(id)",
      repositoryIdentity: content.repositoryIdentity,
      expectedSelectionPin: pin,
      targets: [{ provider: "codex", home: "/Users/Jane's Box/.codex $(touch /tmp/pwn)" }],
      dryRun: true,
    });
    const parsed = parsePosixShellWords(remoteCommand);
    expect(parsed).toEqual([
      "habitat",
      "agent",
      "plugins",
      "sync",
      "--channel",
      "current-main",
      "--content-workspace",
      "/Users/Jane's Box/rawr $HOME $(id)",
      "--repository-identity",
      content.repositoryIdentity,
      "--selection-pin",
      pin,
      "--json",
      "--dry-run",
      "--target",
      "codex=/Users/Jane's Box/.codex $(touch /tmp/pwn)",
    ]);
    const sshArgs = buildSshCommandArgs(
      {
        kind: "ssh",
        destination: "alice@mac-studio",
        port: 2222,
        contentWorkspace: "/Users/Jane's Box/rawr $HOME $(id)",
      },
      remoteCommand
    );
    expect(sshArgs.slice(0, -1)).toEqual([
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "ForwardAgent=no",
      "-o",
      "ClearAllForwardings=yes",
      "-T",
      "-p",
      "2222",
      "--",
      "alice@mac-studio",
    ]);
  });
});
