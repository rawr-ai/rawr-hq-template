import type { ChildProcessResource } from "@habitat-ai/resource-child-process";
import type { ContentWorkspaceResource } from "@habitat-ai/resource-content-workspace";
import { Effect, Stream } from "effect";
import type { ChildProcess } from "effect/process";
import { describe, expect, it, vi } from "vitest";
import type { Client } from "../../../../src/client";
import type {
  ProviderStatusResult,
  ProviderSyncPreviewResult,
  ProviderSyncRequest,
  ProviderSyncResult,
  ProviderTarget,
} from "../../../../src/service/modules/providers/model/dto/provider-lifecycle";
import {
  SSH_SYNC_APPLY_PREFLIGHT_FLAG,
  SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG,
  SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG,
  SSH_SYNC_STDIN_FLAG,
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
import {
  claudeTarget,
  oldRevision,
  skippedReleaseFixture,
} from "../../../support/modules/providers/skipped-release";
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
  readonly stdin: ChildProcess.CommandOptions["stdin"];
  readonly planOnly: boolean;
}

type RemoteSpawnResponse = Readonly<{
  exitCode: number;
  exitDelayMs?: number;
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
        stdin: command.options.stdin,
        planOnly:
          remoteArgv.includes("--dry-run") ||
          remoteArgv.includes(`--${SSH_SYNC_APPLY_PREFLIGHT_FLAG}`),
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
            exitCode:
              response.exitDelayMs === undefined
                ? Effect.succeed(response.exitCode)
                : Effect.succeed(response.exitCode).pipe(Effect.delay(response.exitDelayMs)),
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
  const applyPreflight = remoteArgv.includes(`--${SSH_SYNC_APPLY_PREFLIGHT_FLAG}`);
  const argv = remoteArgv;
  expect(argv.slice(0, 3)).toEqual(["habitat", "agent", "plugins"]);
  const subcommand = argv[3];
  let contentWorkspace: string | undefined;
  let repositoryIdentity: string | undefined;
  let expectedSelectionPin: string | undefined;
  let claudeFromRef: string | undefined;
  let dryRun = false;
  const targets: ProviderTarget[] = [];
  const expectedCodexDisabledPreservation: string[] = [];

  for (let index = 4; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "--json" || token === `--${SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG}`) continue;
    if (token === `--${SSH_SYNC_APPLY_PREFLIGHT_FLAG}`) continue;
    if (token === `--${SSH_SYNC_STDIN_FLAG}`) continue;
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    const value = argv[++index]!;
    if (token === "--channel") {
      expect(value).toBe("current-main");
    } else if (token === "--content-workspace") {
      contentWorkspace = value;
    } else if (token === "--repository-identity") {
      repositoryIdentity = value;
    } else if (token === "--selection-pin") {
      expectedSelectionPin = value;
    } else if (token === "--claude-from-ref") {
      claudeFromRef = value;
    } else if (token === `--${SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG}`) {
      expectedCodexDisabledPreservation.push(value);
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
    {
      ...requestBase,
      ...(claudeFromRef === undefined ? {} : { claudeFromRef }),
      ...(dryRun ? { dryRun: true as const } : {}),
      ...(applyPreflight ? { applyPreflight: true as const } : {}),
      ...(expectedCodexDisabledPreservation.length === 0
        ? {}
        : { expectedCodexDisabledPreservation }),
    },
    testInvocation
  );
  return {
    exitCode: exitCodeForResult("providers.sync", result),
    stdout: `${JSON.stringify({ operation: "providers.sync", result })}\n`,
  };
}

describe("multi-location SSH sync, selection pinning, and group admission (HAB-12)", () => {
  it("refuses unbound Claude recovery before opening a provider", async () => {
    const content = selectedContent();
    const providers = new FakeNativeProviders([]);
    const { client } = createProviderLifecycleClient(content, providers);
    const expectedSelectionPin = selectedContentPin(content)!;
    const targets = [{ provider: "claude", home: "/tmp/claude" }] as const;
    for (const input of [
      { targets, claudeFromRef: "content-v4" },
      { expectedSelectionPin, claudeFromRef: "content-v4" },
      { targets, expectedSelectionPin, claudeFromRef: "refs/tags/content-v4" },
      { targets, expectedSelectionPin, claudeFromRef: "content..v4" },
    ]) {
      await expect(
        client.providers.sync({ ...channelRequest, ...input }, testInvocation)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(providers.acquisitionCalls).toEqual([]);
  });

  it("passes both refs only to the SSH phases that actually target Claude", async () => {
    const peer = skippedReleaseFixture();
    const content = peer.chosen;
    const agy = { provider: "antigravity", home: "/tmp/agy" } as const;
    const session = fakeNativeSession({
      target: agy,
      content,
      marketplace: "stale",
      installed: ["cognition"],
    });
    const remote = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const { childProcess, calls } = makeFakeSshChildProcess((call) =>
      executeRemoteClientCli(
        call.destination === "host-a" ? peer.client : remote.client,
        call.remoteArgv
      )
    );
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([]), {
      childProcess,
    });
    const expectedSelectionPin = selectedContentPin(content)!;
    const request: ProviderSyncRequest = {
      ...channelRequest,
      expectedSelectionPin,
      claudeFromRef: oldRevision,
      targets: [
        {
          ...claudeTarget,
          location: { kind: "ssh", destination: "host-a", contentWorkspace: "/srv/a" },
        },
        { ...agy, location: { kind: "ssh", destination: "host-b", contentWorkspace: "/srv/b" } },
      ],
    };
    const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
    expect(preview.classification).toBe("Planned");
    expect(peer.claude.mutationCalls()).toEqual([]);
    expect(session.mutationCalls()).toEqual([]);
    const applied = await client.providers.sync(request, testInvocation);
    expect(applied.classification).toBe("Changed");
    expect(peer.add).toHaveBeenCalledExactlyOnceWith(
      peer.chosenSource,
      {
        identity: "rawr-hq",
        authorizedPreviousRevision: oldRevision,
      },
      []
    );
    for (const host of ["host-a", "host-b"]) {
      const phases = calls.filter((call) => call.destination === host);
      expect(phases.map((call) => call.planOnly)).toEqual([true, true, true, false]);
      for (const { remoteArgv } of phases) {
        expect(remoteArgv[remoteArgv.indexOf("--selection-pin") + 1]).toBe(expectedSelectionPin);
        const index = remoteArgv.indexOf("--claude-from-ref");
        if (host === "host-a") expect(remoteArgv[index + 1]).toBe(request.claudeFromRef);
        else expect(index).toBe(-1);
      }
    }
  });

  it.each(["unreachable", "missing preflight"])(
    "blocks local writes when the SSH Claude peer cannot prove recovery (%s)",
    async (reason) => {
      const peer = skippedReleaseFixture({ unreachable: reason === "unreachable" });
      if (reason === "missing preflight")
        Object.assign(peer.claude, { inspectMarketplaceAdd: undefined });
      const target = { provider: "antigravity", home: "/tmp/local-agy" } as const;
      const local = fakeNativeSession({
        target,
        content: peer.chosen,
        marketplace: "stale",
        installed: ["cognition"],
      });
      const { childProcess, calls } = makeFakeSshChildProcess((call) =>
        executeRemoteClientCli(peer.client, call.remoteArgv)
      );
      const { client } = createProviderLifecycleClient(
        peer.chosen,
        new FakeNativeProviders([local]),
        { childProcess }
      );
      const result = await client.providers.sync(
        {
          ...channelRequest,
          expectedSelectionPin: selectedContentPin(peer.chosen)!,
          claudeFromRef: oldRevision,
          targets: [
            target,
            {
              ...claudeTarget,
              location: { kind: "ssh", destination: "host-a", contentWorkspace: "/srv/a" },
            },
          ],
        },
        testInvocation
      );
      expect(result.classification).toBe(reason === "unreachable" ? "Blocked" : "Failed");
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          code: reason === "unreachable" ? "MarketplaceCollision" : "TargetUnavailable",
        })
      );
      expect(calls.map((call) => call.planOnly)).toEqual([true]);
      expect(local.mutationCalls()).toEqual([]);
      expect(peer.claude.mutationCalls()).toEqual([]);
    }
  );

  it("starts no SSH apply after cancellation in the last local postcondition", async () => {
    const controller = new AbortController();
    const content = selectedContent();
    const localTarget = { provider: "antigravity", home: "/tmp/local-antigravity" } as const;
    const remoteTarget = { provider: "antigravity", home: "/tmp/remote-antigravity" } as const;
    const localSession = fakeNativeSession({
      target: localTarget,
      content,
      marketplace: "stale",
      installed: ["cognition"],
      onInventory: () => {
        if (localSession.mutationCalls().at(-1) === "mutate:marketplace-add") controller.abort();
      },
    });
    const remoteSession = fakeNativeSession({
      target: remoteTarget,
      content,
      marketplace: "stale",
      installed: ["cognition"],
    });
    const remote = createProviderLifecycleClient(content, new FakeNativeProviders([remoteSession]));
    const { childProcess, calls } = makeFakeSshChildProcess((call) =>
      executeRemoteClientCli(remote.client, call.remoteArgv)
    );
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([localSession]),
      {
        childProcess,
      }
    );

    await expect(
      client.providers.sync(
        {
          ...channelRequest,
          targets: [
            localTarget,
            {
              ...remoteTarget,
              location: { kind: "ssh", destination: "remote-a", contentWorkspace: "/srv/rawr-hq" },
            },
          ],
        },
        { ...testInvocation, signal: controller.signal }
      )
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(localSession.mutationCalls()).toEqual([
      "mutate:marketplace-remove",
      "mutate:marketplace-add",
    ]);
    expect(calls.map((call) => ({ subcommand: call.subcommand, planOnly: call.planOnly }))).toEqual(
      [
        { subcommand: "sync", planOnly: true },
        { subcommand: "sync", planOnly: true },
      ]
    );
    expect(remoteSession.mutationCalls()).toEqual([]);
  });

  it.each([
    { marketplace: "exact", classification: "Converged" },
    { marketplace: "unrelated", classification: "Blocked" },
  ] as const)(
    "keeps missing Codex catalog sources in dry runs only when the SSH group is $classification",
    async ({ marketplace, classification }) => {
      const content = selectedContent();
      const target = { provider: "codex", home: "/Users/remote/.codex" } as const;
      const remoteSession = fakeNativeSession({
        target,
        content,
        marketplace,
        installed: ["cognition"],
      });
      const sources = { selectors: ["missing@imported"], additionalCount: 0 };
      remoteSession.setCodexRuntimeInventory({ codexMissingLocalCatalogSources: sources });
      const remote = createProviderLifecycleClient(
        content,
        new FakeNativeProviders([remoteSession])
      );
      const { childProcess, calls } = makeFakeSshChildProcess((call) =>
        executeRemoteClientCli(remote.client, call.remoteArgv)
      );
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([]), {
        childProcess,
      });
      const request: ProviderSyncRequest = {
        ...channelRequest,
        targets: [
          {
            ...target,
            location: { kind: "ssh", destination: "remote-a", contentWorkspace: "/srv/rawr-hq" },
          },
        ],
      };

      const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
      const applied = await client.providers.sync(request, testInvocation);

      expect(preview.classification).toBe(
        classification === "Converged" ? "Incomplete" : "Blocked"
      );
      expect(preview.targets[0]?.classification).toBe(classification);
      expect(applied.classification).toBe(classification);
      const previewFacts = preview.targets[0]!.facts;
      expect(previewFacts).toContainEqual(
        expect.objectContaining({ kind: "codex-local-catalog-sources-missing", sources })
      );
      const sharedFacts = previewFacts.filter(
        (fact) => fact.kind !== "codex-local-catalog-sources-missing"
      );
      expect(sharedFacts.length).toBeGreaterThan(0);
      expect(applied.targets[0]?.facts).toEqual(sharedFacts);
      expect(applied.targets[0]?.issues).toEqual(preview.targets[0]?.issues);
      expect(calls.map((call) => call.planOnly)).toEqual([true, true]);
      expect(remoteSession.mutationCalls()).toEqual([]);
    }
  );

  it("rejects an apply preflight combined with dry-run before native observation", async () => {
    const content = selectedContent();
    const target = channelRequest.targets[0];
    const session = fakeNativeSession({ target, content, installed: ["cognition"] });
    const providers = new FakeNativeProviders([session]);
    const { client } = createProviderLifecycleClient(content, providers);
    const expectedSelectionPin = selectedContentPin(content)!;
    await expect(
      client.providers.sync(
        { ...channelRequest, dryRun: true, applyPreflight: true, expectedSelectionPin },
        testInvocation
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.providers.sync({ ...channelRequest, applyPreflight: true }, testInvocation)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.providers.sync(
        {
          ...channelRequest,
          expectedSelectionPin,
          applyPreflight: true,
          targets: [
            {
              ...target,
              location: { kind: "ssh", destination: "remote-a", contentWorkspace: "/srv/rawr-hq" },
            },
          ],
        },
        testInvocation
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(providers.acquisitionCalls).toEqual([]);
  });

  it("rejects invalid or incomplete SSH preservation digests before provider acquisition", async () => {
    const content = selectedContent();
    const target = channelRequest.targets[0];
    const session = fakeNativeSession({ target, content, installed: ["cognition"] });
    const providers = new FakeNativeProviders([session]);
    const { client } = createProviderLifecycleClient(content, providers);
    const expectedSelectionPin = selectedContentPin(content)!;
    const digest = `sha256_${"a".repeat(64)}`;

    for (const expectedCodexDisabledPreservation of [
      ["invalid"],
      [digest, `sha256_${"b".repeat(64)}`],
    ]) {
      await expect(
        client.providers.sync(
          {
            ...channelRequest,
            expectedSelectionPin,
            expectedCodexDisabledPreservation,
          },
          testInvocation
        )
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(providers.acquisitionCalls).toEqual([]);
  });

  it("requires guarded peer inventory for ordinary preview while preserving pinned apply preparation", async () => {
    const content = selectedContent();
    const target = { provider: "codex", home: "/Users/remote/.codex" } as const;
    const remote = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([fakeNativeSession({ target, content, installed: ["cognition"] })])
    );
    let omitPreparationMarker = false;
    const { childProcess, calls } = makeFakeSshChildProcess(async (call) => {
      const response = await executeRemoteClientCli(remote.client, call.remoteArgv);
      const envelope = JSON.parse(response.stdout!);
      if (call.remoteArgv.includes(`--${SSH_SYNC_APPLY_PREFLIGHT_FLAG}`)) {
        expect(envelope.result).toHaveProperty("applyPreflight", true);
        expect(envelope.result).not.toHaveProperty("dryRun");
        if (!omitPreparationMarker) return response;
        delete envelope.result.applyPreflight;
        envelope.result.dryRun = true;
      } else {
        for (const entry of envelope.result.targets) delete entry.readOnlyCodexInventory;
      }
      return { ...response, stdout: JSON.stringify(envelope) };
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([]), {
      childProcess,
    });
    const request = {
      ...channelRequest,
      targets: [
        {
          ...target,
          location: { kind: "ssh", destination: "remote-a", contentWorkspace: "/srv/rawr-hq" },
        },
      ],
    } as const;

    const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
    expect(preview).toMatchObject({
      classification: "Failed",
      targets: [
        {
          classification: "Failed",
          issues: [
            {
              code: "TargetUnavailable",
              detail: "Remote host remote-a did not confirm OS-enforced read-only Codex inventory.",
            },
          ],
        },
      ],
    });
    expect(calls[0]?.remoteArgv).toContain(`--${SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG}`);

    const applied = await client.providers.sync(request, testInvocation);
    expect(applied.classification).toBe("Converged");
    expect(calls[1]?.remoteArgv).toContain(`--${SSH_SYNC_APPLY_PREFLIGHT_FLAG}`);
    expect(calls[1]?.remoteArgv).not.toContain("--dry-run");

    omitPreparationMarker = true;
    const incompatible = await client.providers.sync(request, testInvocation);
    expect(incompatible).toMatchObject({
      classification: "Failed",
      targets: [{ operations: [], issues: [{ code: "TargetUnavailable" }] }],
    });
    expect(calls).toHaveLength(3);
    expect(calls[2]?.remoteArgv).toEqual(calls[1]?.remoteArgv);
  });

  it("waits for a live SSH preview beyond the former two-minute batch deadline", async () => {
    const content = selectedContent();
    const target = { provider: "codex", home: "/Users/remote/.codex" } as const;
    const remoteSession = fakeNativeSession({ target, content, marketplace: "absent" });
    const remote = createProviderLifecycleClient(content, new FakeNativeProviders([remoteSession]));
    const { childProcess, calls } = makeFakeSshChildProcess(async (call) => ({
      ...(await executeRemoteClientCli(remote.client, call.remoteArgv)),
      exitDelayMs: 121_000,
    }));
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([]), {
      childProcess,
    });

    vi.useFakeTimers();
    try {
      const preview = client.providers.sync(
        {
          ...channelRequest,
          dryRun: true,
          targets: [
            {
              ...target,
              location: { kind: "ssh", destination: "slow-host", contentWorkspace: "/srv/rawr-hq" },
            },
          ],
        },
        testInvocation
      );
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect((await preview).classification).toBe("Planned");
      expect(calls.map((call) => call.planOnly)).toEqual([true]);
      expect(remoteSession.mutationCalls()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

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
    expect(calls.every((call) => call.planOnly)).toBe(true);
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

    const settledPreview = await client.providers.sync(
      {
        ...channelRequest,
        targets,
        dryRun: true,
        expectedSelectionPin: preview.selection!.selectionPin!,
      },
      testInvocation
    );
    expect(settledPreview).toMatchObject({
      classification: "Incomplete",
      managedOperationCount: 0,
      targets: [
        { classification: "Converged", codexSkillDiscovery: { reason: "ObservationMissing" } },
        { classification: "Converged", codexSkillDiscovery: { reason: "RemoteTarget" } },
        { classification: "Converged", codexSkillDiscovery: { reason: "RemoteTarget" } },
      ],
    });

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

    // Every dispatched sync phase requires the receiver protocol and keeps SSH stdin open.
    for (const call of calls) {
      const marker = `--${SSH_SYNC_STDIN_FLAG}`;
      const stdin = call.stdin;
      if (call.subcommand === "status") {
        expect(call.remoteArgv).not.toContain(marker);
        if (!Stream.isStream(stdin)) throw new Error("Expected status stdin stream.");
        expect(await Effect.runPromise(Stream.runCollect(stdin))).toEqual([]);
      } else {
        expect(call.remoteArgv.filter((arg) => arg === marker)).toHaveLength(1);
        expect(stdin).toMatchObject({ endOnDone: false });
        if (typeof stdin !== "object" || Stream.isStream(stdin)) {
          throw new Error("Expected sync stdin configuration.");
        }
        if (!Stream.isStream(stdin.stream)) throw new Error("Expected sync stdin stream.");
        expect(await Effect.runPromise(Stream.runCollect(stdin.stream))).toEqual([
          Uint8Array.of(1),
        ]);
      }
    }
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
    expect(calls.every((call) => call.planOnly)).toBe(true);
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
      expect(call.planOnly).toBe(true);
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
    expect(calls.every((call) => call.planOnly)).toBe(true);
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
    expect(calls.filter((call) => call.destination === "host-b" && !call.planOnly)).toHaveLength(0);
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

  it.each(["lost SSH reply", "invalid confirmed operation history"] as const)(
    "preserves confirmed progress and reports an unobserved remote apply after %s",
    async (failure) => {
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
      let loseHostAApplyResult = true;

      const { childProcess } = makeFakeSshChildProcess(async (call) => {
        const response = await executeRemoteClientCli(
          call.destination === "host-a" ? hostAClient : hostBClient,
          call.remoteArgv
        );
        if (call.destination !== "host-a" || call.planOnly || !loseHostAApplyResult) {
          return response;
        }
        if (failure === "lost SSH reply") {
          return { exitCode: 255, stderr: "packet_write_wait: Broken pipe" };
        }
        const envelope = JSON.parse(response.stdout!) as {
          operation: string;
          result: ProviderSyncResult;
        };
        return {
          ...response,
          stdout: JSON.stringify({
            ...envelope,
            result: {
              ...envelope.result,
              targets: envelope.result.targets.map((target) => ({ ...target, operations: [] })),
            },
          }),
        };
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
      expect(uncertain.targets[0]?.operations.length).toBeGreaterThan(0);
      expect(uncertain.targets[1]).toMatchObject({
        classification: "Uncertain",
        attempted: { kind: "remote-apply" },
        operations: [],
      });
      expect(hostASession.mutationCalls().length).toBeGreaterThan(0);
      expect(hostBSession.mutationCalls()).toEqual([]);

      loseHostAApplyResult = false;
      const rerun = await client.providers.sync(request, testInvocation);
      expect(rerun.classification).toBe("Changed");
      expect(rerun.targets.map((entry) => entry.classification)).toEqual([
        "Converged",
        "Converged",
        "Changed",
      ]);
    }
  );

  it.each([
    ["absent selection", (result: ProviderSyncPreviewResult) => ({ ...result, selection: null })],
    [
      "different source with an echoed pin",
      (result: ProviderSyncPreviewResult) => ({
        ...result,
        selection: { ...result.selection, sourceCommit: "b".repeat(40) },
      }),
    ],
    [
      "different target",
      (result: ProviderSyncPreviewResult) => ({
        ...result,
        targets: result.targets.map((entry) => ({
          ...entry,
          target: { ...entry.target, home: "/Users/other/.codex" },
        })),
      }),
    ],
    [
      "aggregate refusal with a plan and the wrong pin",
      (result: ProviderSyncPreviewResult) => ({
        ...result,
        classification: "Blocked",
        selection: { ...result.selection, selectionPin: `sp1_${"a".repeat(64)}` },
      }),
    ],
  ] as const)("blocks all writes on a final remote preview with %s", async (_label, alter) => {
    const content = selectedContent();
    const localTarget = channelRequest.targets[0];
    const remoteTarget = { provider: "codex", home: "/Users/remote/.codex" } as const;
    const localSession = fakeNativeSession({ target: localTarget, content, marketplace: "absent" });
    const remoteSession = fakeNativeSession({
      target: remoteTarget,
      content,
      marketplace: "absent",
    });
    const remote = createProviderLifecycleClient(content, new FakeNativeProviders([remoteSession]));
    let previews = 0;
    const { childProcess, calls } = makeFakeSshChildProcess(async (call) => {
      const response = await executeRemoteClientCli(remote.client, call.remoteArgv);
      if (++previews !== 2) return response;
      const envelope = JSON.parse(response.stdout!) as {
        operation: string;
        result: ProviderSyncPreviewResult;
      };
      return {
        ...response,
        stdout: JSON.stringify({ ...envelope, result: alter(envelope.result) }),
      };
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
          localTarget,
          {
            ...remoteTarget,
            location: { kind: "ssh", destination: "remote-a", contentWorkspace: "/srv/rawr-hq" },
          },
        ],
      },
      testInvocation
    );

    expect(result.classification).toBe("Failed");
    expect(result.targets.map((entry) => entry.classification)).toEqual(["NotAttempted", "Failed"]);
    expect(result.targets[1]?.target.home).toBe(remoteTarget.home);
    expect(result.targets[1]?.issues[0]?.code).toBe("TargetUnavailable");
    expect(calls.map((call) => call.planOnly)).toEqual([true, true]);
    expect(localSession.mutationCalls()).toEqual([]);
    expect(remoteSession.mutationCalls()).toEqual([]);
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
      `--${SSH_SYNC_STDIN_FLAG}`,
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
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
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

  it("observes each drifted local and SSH target once during grouped dry-run while preserving full apply preflight", async () => {
    const content = selectedContent(["cognition", "docs"]);
    const sharedHome = "/Users/dev/.codex";
    const localSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "stale",
      installed: ["cognition", "docs"],
      staleFiles: ["docs"],
    });
    const remoteSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "stale",
      installed: ["cognition", "docs"],
      staleFiles: ["docs"],
    });
    const localProviders = new FakeNativeProviders([localSession]);
    const remoteProviders = new FakeNativeProviders([remoteSession]);
    const remote = createProviderLifecycleClient(content, remoteProviders);
    const { childProcess, calls } = makeFakeSshChildProcess((call) =>
      executeRemoteClientCli(remote.client, call.remoteArgv)
    );
    const local = createProviderLifecycleClient(content, localProviders, { childProcess });
    const targets: ProviderTarget[] = [
      { provider: "codex", home: sharedHome },
      {
        provider: "codex",
        home: sharedHome,
        location: { kind: "ssh", destination: "pro-host", contentWorkspace: "/srv/rawr-hq" },
      },
    ];

    const preview = await local.client.providers.sync(
      { ...channelRequest, targets, dryRun: true },
      testInvocation
    );
    expect(preview.classification).toBe("Planned");
    expect(localProviders.acquisitionCalls).toHaveLength(1);
    expect(localSession.calls.filter((call) => call === "probe")).toHaveLength(1);
    expect(localSession.calls.filter((call) => call === "inventory")).toHaveLength(1);
    expect(localSession.inventoryOptionsCalls).toEqual([
      expect.objectContaining({
        observeRuntimeCapabilities: true,
        runtimeSelectedMarketplace: "rawr-hq",
        observePluginConfigForMarketplace: "rawr-hq",
      }),
    ]);
    expect(calls.map((call) => call.planOnly)).toEqual([true]);
    expect(remoteProviders.acquisitionCalls).toHaveLength(1);
    expect(remoteSession.calls.filter((call) => call === "probe")).toHaveLength(1);
    expect(remoteSession.calls.filter((call) => call === "inventory")).toHaveLength(1);
    expect(remoteSession.inventoryOptionsCalls).toEqual([
      expect.objectContaining({
        observeRuntimeCapabilities: true,
        runtimeSelectedMarketplace: "rawr-hq",
        observePluginConfigForMarketplace: "rawr-hq",
      }),
    ]);
    expect(local.remoteObservationCalls).toHaveLength(1);
    expect(remote.remoteObservationCalls).toHaveLength(1);
    expect(localSession.mutationCalls()).toEqual([]);
    expect(remoteSession.mutationCalls()).toEqual([]);

    // Apply preserves its own two-pass all-target preflight before the first write while each
    // SSH preview child performs only one full observation instead of nested repeats.
    const callsBeforeApply = calls.length;
    const localProbesBeforeApply = localSession.calls.filter((call) => call === "probe").length;
    const remoteProbesBeforeApply = remoteSession.calls.filter((call) => call === "probe").length;
    const applied = await local.client.providers.sync(
      {
        ...channelRequest,
        targets,
        expectedSelectionPin: preview.selection!.selectionPin!,
      },
      testInvocation
    );
    expect(applied.classification).toBe("Changed");
    expect(calls.slice(callsBeforeApply).map((call) => call.planOnly)).toEqual([true, true, false]);
    expect(
      localSession.calls.filter((call) => call === "probe").length - localProbesBeforeApply
    ).toBe(2);
    // 1 per SSH preview (x2) + 2 inside SSH apply child = 4 (down from 6 with nested preview repeats).
    expect(
      remoteSession.calls.filter((call) => call === "probe").length - remoteProbesBeforeApply
    ).toBe(4);
  });

  it("revalidates local channel selection after the single SSH dry-run preview and reports SourceChanged", async () => {
    const content = selectedContent(["cognition"]);
    const sharedHome = "/Users/dev/.codex";
    const localSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const remoteSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const remote = createProviderLifecycleClient(content, new FakeNativeProviders([remoteSession]));
    let channelChangedDuringSsh = false;
    const { childProcess, calls } = makeFakeSshChildProcess(async (call) => {
      const response = await executeRemoteClientCli(remote.client, call.remoteArgv);
      channelChangedDuringSsh = true;
      return response;
    });
    const local = createProviderLifecycleClient(content, new FakeNativeProviders([localSession]), {
      childProcess,
      transformContentWorkspace: (delegate) =>
        Object.freeze({
          ...delegate,
          inspectGitRef: (input: Parameters<ContentWorkspaceResource<never>["inspectGitRef"]>[0]) =>
            Effect.map(delegate.inspectGitRef(input), (observation) =>
              channelChangedDuringSsh && input.refName === "refs/heads/main"
                ? Object.freeze({ ...observation, tree: "9".repeat(40) })
                : observation
            ),
        }),
    });

    const preview = await local.client.providers.sync(
      {
        ...channelRequest,
        dryRun: true,
        targets: [
          { provider: "codex", home: sharedHome },
          {
            provider: "codex",
            home: sharedHome,
            location: { kind: "ssh", destination: "pro-host", contentWorkspace: "/srv/rawr-hq" },
          },
        ],
      },
      testInvocation
    );

    expect(channelChangedDuringSsh).toBe(true);
    expect(preview.classification).toBe("Blocked");
    expect(preview.issues).toContainEqual(expect.objectContaining({ code: "SourceChanged" }));
    expect(
      preview.targets.every(
        (target) => "plannedSteps" in target && target.plannedSteps.length === 0
      )
    ).toBe(true);
    expect(localSession.calls.filter((call) => call === "inventory")).toHaveLength(1);
    expect(calls.map((call) => call.planOnly)).toEqual([true]);
    expect(remoteSession.calls.filter((call) => call === "inventory")).toHaveLength(1);
    expect(local.remoteObservationCalls).toEqual([]);
    expect(localSession.mutationCalls()).toEqual([]);
    expect(remoteSession.mutationCalls()).toEqual([]);
  });

  it("blocks grouped apply when a remote foreign skill conflict appears between preview and apply", async () => {
    const content = selectedContent();
    const sharedHome = "/Users/dev/.codex";
    const localSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const remoteSession = fakeNativeSession({
      target: { provider: "codex", home: sharedHome },
      content,
      marketplace: "absent",
    });
    const remote = createProviderLifecycleClient(content, new FakeNativeProviders([remoteSession]));
    const { childProcess, calls } = makeFakeSshChildProcess((call) =>
      executeRemoteClientCli(remote.client, call.remoteArgv)
    );
    const local = createProviderLifecycleClient(content, new FakeNativeProviders([localSession]), {
      childProcess,
    });
    const targets: ProviderTarget[] = [
      { provider: "codex", home: sharedHome },
      {
        provider: "codex",
        home: sharedHome,
        location: { kind: "ssh", destination: "pro-host", contentWorkspace: "/srv/rawr-hq" },
      },
    ];

    const preview = await local.client.providers.sync(
      { ...channelRequest, targets, dryRun: true },
      testInvocation
    );
    expect(preview.classification).toBe("Planned");
    expect(calls.map((call) => call.planOnly)).toEqual([true]);

    // A conflicting foreign skill appears on the remote host between preview and apply.
    remoteSession.setForeignPlugin("cognition", "independent", true, {
      enabled: true,
      runtime: {
        capabilities: [{ surface: "skill", name: "cognition:cognition" }],
        unobserved: [],
      },
    });

    const applied = await local.client.providers.sync(
      {
        ...channelRequest,
        targets,
        expectedSelectionPin: preview.selection!.selectionPin!,
      },
      testInvocation
    );
    expect(applied.classification).toBe("Blocked");
    expect(applied.targets[1]?.issues).toContainEqual(
      expect.objectContaining({ code: "RuntimeCapabilityConflict" })
    );
    expect(calls.map((call) => call.planOnly)).toEqual([true, true]);
    expect(localSession.mutationCalls()).toEqual([]);
    expect(remoteSession.mutationCalls()).toEqual([]);
  });

  it.each(["remote-blocked", "local-blocked", "remote-failed"] as const)(
    "observes each target once without remote tag checks on a %s grouped dry run",
    async (mode) => {
      const content = selectedContent();
      const sharedHome = "/Users/dev/.codex";
      const localSession = fakeNativeSession({
        target: { provider: "codex", home: sharedHome },
        content,
        marketplace: mode === "local-blocked" ? "unrelated" : "absent",
      });
      const remoteSession = fakeNativeSession({
        target: { provider: "codex", home: sharedHome },
        content,
        marketplace: mode === "remote-blocked" ? "unrelated" : "absent",
      });
      const remote = createProviderLifecycleClient(
        content,
        new FakeNativeProviders([remoteSession])
      );
      const { childProcess, calls } = makeFakeSshChildProcess(async (call) => {
        if (mode === "remote-failed") {
          return {
            exitCode: 255,
            stderr: "ssh: connect to host pro-host port 22: Connection refused",
          };
        }
        return executeRemoteClientCli(remote.client, call.remoteArgv);
      });
      const local = createProviderLifecycleClient(
        content,
        new FakeNativeProviders([localSession]),
        {
          childProcess,
        }
      );

      const preview = await local.client.providers.sync(
        {
          ...channelRequest,
          dryRun: true,
          targets: [
            { provider: "codex", home: sharedHome },
            {
              provider: "codex",
              home: sharedHome,
              location: { kind: "ssh", destination: "pro-host", contentWorkspace: "/srv/rawr-hq" },
            },
          ],
        },
        testInvocation
      );

      expect(preview.classification).toBe(mode === "remote-failed" ? "Failed" : "Blocked");
      expect(
        preview.targets.every(
          (target) => "plannedSteps" in target && target.plannedSteps.length === 0
        )
      ).toBe(true);
      expect(localSession.calls.filter((call) => call === "inventory")).toHaveLength(1);
      expect(calls.map((call) => call.planOnly)).toEqual([true]);
      expect(remoteSession.calls.filter((call) => call === "inventory")).toHaveLength(
        mode === "remote-failed" ? 0 : 1
      );
      expect(local.remoteObservationCalls).toEqual([]);
      expect(localSession.mutationCalls()).toEqual([]);
      expect(remoteSession.mutationCalls()).toEqual([]);
    }
  );
});

describe("SSH Codex disabled-member preservation", () => {
  const flag = `--${SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG}`;
  const selector = "cognition@rawr-hq";
  type EvidenceChange =
    | "older peer"
    | "missing sibling proof"
    | "changed sibling version"
    | "child enabled"
    | "swapped homes";

  function setup(change?: EvidenceChange) {
    const content = selectedContent(["cognition", "docs"]);
    const localTarget = channelRequest.targets[0];
    const primary = { provider: "codex", home: "/Users/a-planned/.codex" } as const;
    const sibling = { provider: "codex", home: "/Users/a-converged/.codex" } as const;
    const later = { provider: "codex", home: "/Users/b-planned/.codex" } as const;
    const settled = { provider: "codex", home: "/Users/c-converged/.codex" } as const;
    const localSession = fakeNativeSession({ target: localTarget, content, marketplace: "absent" });
    const primarySession = fakeNativeSession({
      target: primary,
      content,
      marketplace: "stale",
      installed: ["cognition"],
      observeCodexMarketplaceRevision: true,
      hideCodexCatalogDuringRefresh: true,
      codexVersion: "codex-cli 0.180.0",
    });
    const siblingSession = fakeNativeSession({
      target: sibling,
      content,
      marketplace: change === "swapped homes" ? "stale" : "exact",
      installed: ["cognition", "docs"],
      observeCodexMarketplaceRevision: true,
      codexVersion: "codex-cli 0.180.0",
    });
    for (const session of [primarySession, siblingSession]) {
      session.setPluginEnabled("cognition", false);
      session.setCodexPluginConfiguredDisabled(selector);
    }
    const laterSession = fakeNativeSession({ target: later, content, marketplace: "absent" });
    const settledSession = fakeNativeSession({
      target: settled,
      content,
      installed: ["cognition", "docs"],
    });
    const remoteClients: Record<string, Client> = {
      "host-a": createProviderLifecycleClient(
        content,
        new FakeNativeProviders([primarySession, siblingSession])
      ).client,
      "host-b": createProviderLifecycleClient(content, new FakeNativeProviders([laterSession]))
        .client,
      "host-c": createProviderLifecycleClient(content, new FakeNativeProviders([settledSession]))
        .client,
    };
    let hostAPreflights = 0;
    const { childProcess, calls } = makeFakeSshChildProcess(async (call) => {
      const isHostA = call.destination === "host-a";
      const finalPreflight = isHostA && call.planOnly && ++hostAPreflights === 2;
      if (finalPreflight && change === "changed sibling version") {
        siblingSession.setPluginVersion("cognition", "different-installed-version");
      }
      if (isHostA && !call.planOnly && change === "child enabled") {
        primarySession.setCodexPluginConfigured(selector, false);
        primarySession.setPluginEnabled("cognition", true);
      }

      const remoteArgv = [...call.remoteArgv];
      if (isHostA && !call.planOnly && change === "swapped homes") {
        const digestPositions = remoteArgv.flatMap((arg, index) =>
          arg === flag ? [index + 1] : []
        );
        expect(digestPositions).toHaveLength(2);
        const [first, second] = digestPositions as [number, number];
        [remoteArgv[first], remoteArgv[second]] = [remoteArgv[second]!, remoteArgv[first]!];
      }

      const response = await executeRemoteClientCli(remoteClients[call.destination]!, remoteArgv);
      if (isHostA && call.planOnly && change === "older peer") {
        const envelope = JSON.parse(response.stdout!);
        for (const target of envelope.result.targets) delete target.codexDisabledPreservation;
        return { ...response, stdout: JSON.stringify(envelope) };
      }
      if (finalPreflight && change === "missing sibling proof") {
        const envelope = JSON.parse(response.stdout!);
        const target = envelope.result.targets.find(
          (entry: { target: ProviderTarget }) => entry.target.home === sibling.home
        );
        expect(target.classification).toBe("Converged");
        delete target.codexDisabledPreservation;
        return { ...response, stdout: JSON.stringify(envelope) };
      }
      return response;
    });
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([localSession]),
      { childProcess }
    );
    const atHost = (target: ProviderTarget, destination: string): ProviderTarget => ({
      ...target,
      location: { kind: "ssh", destination, contentWorkspace: "/srv/rawr-hq" },
    });
    return {
      client,
      calls,
      primary,
      sibling,
      localSession,
      primarySession,
      siblingSession,
      laterSession,
      settledSession,
      request: {
        ...channelRequest,
        expectedSelectionPin: selectedContentPin(content)!,
        targets: [
          localTarget,
          atHost(primary, "host-a"),
          atHost(sibling, "host-a"),
          atHost(later, "host-b"),
          atHost(settled, "host-c"),
        ],
      },
    };
  }

  it("refuses an older peer without preservation evidence before any target can write", async () => {
    const fixture = setup("older peer");
    const result = await fixture.client.providers.sync(fixture.request, testInvocation);

    expect(result.classification).toBe("Failed");
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "NativeObservationFailed",
        detail: expect.stringContaining(
          "Select a remote Habitat CLI that supports this SSH handoff."
        ),
      })
    );
    expect(fixture.calls.filter(({ destination }) => destination === "host-a")).toHaveLength(1);
    expect(fixture.calls.every(({ planOnly }) => planOnly)).toBe(true);
    for (const session of [
      fixture.localSession,
      fixture.primarySession,
      fixture.siblingSession,
      fixture.laterSession,
      fixture.settledSession,
    ]) {
      expect(session.mutationCalls()).toEqual([]);
    }
  });

  it.each(["missing sibling proof", "changed sibling version"] as const)(
    "refuses the whole group without writes after %s in final preflight",
    async (change) => {
      const fixture = setup(change);
      const result = await fixture.client.providers.sync(fixture.request, testInvocation);

      expect(result.classification).toBe("Failed");
      expect(
        result.targets.find(({ target }) => target.home === fixture.sibling.home)
      ).toMatchObject({
        classification: "Failed",
        operations: [],
        issues: expect.arrayContaining([
          expect.objectContaining({ code: "NativeObservationFailed" }),
        ]),
      });
      expect(
        result.targets.filter(({ classification }) => classification === "NotAttempted")
      ).toHaveLength(4);
      expect(fixture.calls.filter(({ destination }) => destination === "host-a")).toHaveLength(2);
      expect(fixture.calls.every(({ planOnly }) => planOnly)).toBe(true);
      for (const session of [
        fixture.localSession,
        fixture.primarySession,
        fixture.siblingSession,
        fixture.laterSession,
        fixture.settledSession,
      ]) {
        expect(session.mutationCalls()).toEqual([]);
      }
    }
  );

  it("refuses fresh SSH child writes when disablement is lost and retains earlier confirmed work", async () => {
    const fixture = setup("child enabled");
    const result = await fixture.client.providers.sync(fixture.request, testInvocation);

    expect(result.classification).toBe("Partial");
    expect(result.targets[0]).toMatchObject({
      classification: "Changed",
      operations: expect.arrayContaining([{ kind: "marketplace-added", identity: "rawr-hq" }]),
    });
    expect(result.targets.find(({ target }) => target.home === fixture.primary.home)).toMatchObject(
      {
        classification: "Failed",
        operations: [],
        issues: expect.arrayContaining([
          expect.objectContaining({ code: "NativeObservationFailed" }),
        ]),
      }
    );
    expect(
      result.targets.find(({ target }) => target.location?.destination === "host-b")
    ).toMatchObject({
      classification: "NotAttempted",
      operations: [],
    });
    const appliedLocations = fixture.calls.filter(({ planOnly }) => !planOnly);
    expect(appliedLocations.map(({ destination }) => destination)).toEqual(["host-a"]);
    expect(appliedLocations[0]?.remoteArgv).toContain(flag);
    for (const session of [
      fixture.primarySession,
      fixture.siblingSession,
      fixture.laterSession,
      fixture.settledSession,
    ]) {
      expect(session.mutationCalls()).toEqual([]);
    }
  });

  it("refuses two child homes whose preservation digests were swapped", async () => {
    const fixture = setup("swapped homes");
    const result = await fixture.client.providers.sync(fixture.request, testInvocation);

    expect(result.classification).toBe("Partial");
    expect(result.targets[0]?.classification).toBe("Changed");
    const hostATargets = result.targets.filter(
      ({ target }) => target.location?.destination === "host-a"
    );
    expect(hostATargets).toHaveLength(2);
    for (const target of hostATargets) {
      expect(target).toMatchObject({
        classification: "Failed",
        operations: [],
        issues: expect.arrayContaining([
          expect.objectContaining({ code: "NativeObservationFailed" }),
        ]),
      });
    }
    expect(
      fixture.calls.filter(({ planOnly }) => !planOnly).map(({ destination }) => destination)
    ).toEqual(["host-a"]);
    expect(fixture.primarySession.mutationCalls()).toEqual([]);
    expect(fixture.siblingSession.mutationCalls()).toEqual([]);
    expect(fixture.laterSession.mutationCalls()).toEqual([]);
  });

  it("binds the planned Codex target and leaves converged siblings and locations out of apply", async () => {
    const fixture = setup();
    const result = await fixture.client.providers.sync(fixture.request, testInvocation);

    expect(result.classification).toBe("Changed");
    const primary = result.targets.find(({ target }) => target.home === fixture.primary.home);
    expect(primary?.operations).toEqual([
      { kind: "marketplace-removed", identity: "rawr-hq" },
      { kind: "marketplace-added", identity: "rawr-hq" },
      { kind: "plugin-installed", selector: "docs@rawr-hq" },
    ]);
    expect(primary?.facts).toContainEqual(
      expect.objectContaining({ kind: "plugin-disabled", subject: selector })
    );
    expect(result.targets.find(({ target }) => target.home === fixture.sibling.home)).toMatchObject(
      {
        classification: "Converged",
        operations: [],
      }
    );
    const applies = fixture.calls.filter(({ planOnly }) => !planOnly);
    expect(applies.map(({ destination }) => destination)).toEqual(["host-a", "host-b"]);
    expect(applies[0]?.remoteArgv).toContain(`codex=${fixture.primary.home}`);
    expect(applies[0]?.remoteArgv).not.toContain(`codex=${fixture.sibling.home}`);
    expect(applies[0]?.remoteArgv.filter((arg) => arg === flag)).toHaveLength(1);
    const emptySetApply = applies[1]!.remoteArgv;
    expect(emptySetApply.filter((arg) => arg === flag)).toHaveLength(1);
    expect(emptySetApply[emptySetApply.indexOf(flag) + 1]).toMatch(/^sha256_[0-9a-f]{64}$/u);
    expect(
      result.targets.find(({ target }) => target.location?.destination === "host-b")
    ).toMatchObject({
      classification: "Changed",
      facts: expect.not.arrayContaining([expect.objectContaining({ kind: "plugin-disabled" })]),
    });
    expect(fixture.siblingSession.mutationCalls()).toEqual([]);
    expect(fixture.settledSession.mutationCalls()).toEqual([]);
  });
});
