import type { AgentPluginPackageOutputResource } from "@habitat-ai/resource-agent-plugin-package-output";
import type { ChildProcessResource } from "@habitat-ai/resource-child-process";
import type { ContentWorkspaceResource } from "@habitat-ai/resource-content-workspace";
import type { NativeAgentProviderResources } from "@habitat-ai/resource-native-agent-provider";
import type { VersionedContentResource } from "@habitat-ai/resource-versioned-content";
import { Clock, Context, Effect } from "effect";

import { type Client, type CreateClientOptions, createClient } from "../../../src/client";

type LifecycleTestDeps = CreateClientOptions["deps"];

export const testInvocation = Object.freeze({ context: {} });

/** Override only wall-time reads at the native Promise boundary; scheduling stays live. */
export function clockInvocation(now: () => Date) {
  const live = Context.get(Context.empty(), Clock.Clock);
  const read = () => now().getTime();
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: read,
    currentTimeMillis: Effect.sync(read),
    currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
    currentTimeNanos: live.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) => live.sleep(duration),
  };
  return { context: { "effect/context": Context.make(Clock.Clock, clock) } };
}

export function createLifecycleTestClient(overrides: Partial<LifecycleTestDeps> = {}): Client {
  const deps: LifecycleTestDeps = {
    contentWorkspace: unavailableContentWorkspace(),
    packageOutput: unavailablePackageOutput(),
    versionedContent: unavailableVersionedContent(),
    ...unavailableProviderResources(),
    ...overrides,
  };

  return createClient({
    deps,
    scope: {},
    config: {},
  });
}

export function unavailableContentWorkspace(): ContentWorkspaceResource<never> {
  return Object.freeze({
    inspectGitRef: () => unavailableEffect("release Git ref inspection"),
    inspectGitCommit: () => unavailableEffect("exact Git commit inspection"),
    inspectGitWorkspace: () => unavailableEffect("release Git workspace inspection"),
    readGitTree: () => unavailableEffect("release Git tree read"),
    readGitBlob: () => unavailableEffect("release Git blob read"),
    readGitBlobs: () => unavailableEffect("release Git blob batch read"),
    captureGitWorkspaceEvidence: () => unavailableEffect("release Git workspace evidence capture"),
    observeGitStagedIndex: () => unavailableEffect("staged release index observation"),
    readGitBlobAtPath: () => unavailableEffect("release Git path read"),
    isLocalGitAncestor: () => unavailableEffect("release Git ancestry"),
    listGitChangedPaths: () => unavailableEffect("release Git changed paths"),
    inspectWorkspace: () => unavailableEffect("vendor workspace inspection"),
    readFile: () => unavailableEffect("vendor workspace file read"),
    readTree: () => unavailableEffect("vendor workspace tree read"),
    materializeContentTree: () => unavailableEffect("disposable content tree materialization"),
    capture: () => unavailableEffect("vendor preimage capture"),
    apply: () => unavailableEffect("vendor authoring"),
    restore: () => unavailableEffect("vendor restoration"),
    settle: () => unavailableEffect("vendor settlement"),
    release: () => unavailableEffect("vendor capture release"),
  });
}

/** Supplies a fail-fast child-process resource to tests that do not exercise SSH targets. */
export function unavailableChildProcess(): ChildProcessResource {
  return Object.freeze({
    spawn: () => unavailableEffect("child-process spawn"),
  }) as unknown as ChildProcessResource;
}

/** Supplies a fail-fast package-output resource to tests outside Packaging. */
export function unavailablePackageOutput(): AgentPluginPackageOutputResource<never> {
  return Object.freeze({
    encodeCoworkV1: () => unavailableEffect("cowork archive encode"),
    publish: () => unavailableEffect("package output"),
  });
}

/** Supplies a fail-fast versioned-content resource to tests that do not exercise Vendors. */
export function unavailableVersionedContent(): VersionedContentResource<never> {
  return Object.freeze({
    observeRemote: () => unavailableEffect("vendor remote observation"),
    materializeRemote: () => unavailableEffect("vendor remote materialization"),
    isAncestor: () => unavailableEffect("vendor remote ancestry"),
  });
}

/** Supplies a closed fail-fast native provider catalog to tests outside Providers. */
export function unavailableProviderResources(): Readonly<{
  nativeProviders: NativeAgentProviderResources;
}> {
  return {
    nativeProviders: Object.freeze({
      codex: Object.freeze({
        acquire: () => unavailableEffect("Codex native provider acquisition"),
        listLocalPlugins: () => unavailableEffect("Codex local list"),
      }),
      claude: Object.freeze({
        acquire: () => unavailableEffect("Claude native provider acquisition"),
        listLocalPlugins: () => unavailableEffect("Claude local list"),
      }),
      antigravity: Object.freeze({
        acquire: () => unavailableEffect("Antigravity native provider acquisition"),
        listLocalPlugins: () => unavailableEffect("Antigravity local list"),
      }),
    }),
  };
}

function unavailableEffect(label: string): Effect.Effect<never> {
  return Effect.die(new Error(`Unexpected ${label} access in lifecycle service test`));
}
