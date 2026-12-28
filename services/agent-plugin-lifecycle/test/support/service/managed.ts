import assert from "node:assert/strict";
import { AgentPluginPackageOutputRuntimeResource } from "@habitat-ai/resource-agent-plugin-package-output/runtime";
import { ChildProcessRuntimeResource } from "@habitat-ai/resource-child-process/runtime";
import type { ContentWorkspaceResource } from "@habitat-ai/resource-content-workspace";
import { ContentWorkspaceRuntimeResource } from "@habitat-ai/resource-content-workspace/runtime";
import {
  AntigravityNativeAgentProviderRuntimeResource,
  ClaudeNativeAgentProviderRuntimeResource,
  CodexNativeAgentProviderRuntimeResource,
} from "@habitat-ai/resource-native-agent-provider/runtime";
import { VersionedContentRuntimeResource } from "@habitat-ai/resource-versioned-content/runtime";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { defineServerLocalPlugin, useService } from "@habitat-ai/sdk/plugins/server/local";
import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import type { RuntimeResource, RuntimeResourceValue } from "@habitat-ai/sdk/runtime/resources";
import type { ServiceClients } from "@habitat-ai/sdk/service";
import { Cause, Effect, Exit, Queue } from "effect";

import { serviceRuntimeExport } from "../../../src/client";
import {
  unavailableChildProcess,
  unavailablePackageOutput,
  unavailableProviderResources,
  unavailableVersionedContent,
} from "./client";

const services = { lifecycle: useService(serviceRuntimeExport) };

/** Run one local pass with the real service assembly and test-owned resources. */
export async function runManagedLifecycle(
  workspace: ContentWorkspaceResource,
  run: (client: ServiceClients<typeof services>["lifecycle"]) => Effect.Effect<void, unknown>
) {
  const released: string[] = [];
  function supply<R extends RuntimeResource>(resource: R, value: RuntimeResourceValue<R>) {
    const provider = defineRuntimeProvider({
      id: `fixture.${resource.id}`,
      title: resource.title,
      provides: resource,
      requires: [],
      build: () =>
        providerFx.acquireRelease({
          acquire: Effect.succeed(value),
          release: () =>
            Effect.sync(() => {
              released.push(resource.id);
            }),
        }),
    });
    return providerSelection({ provider });
  }

  const { nativeProviders } = unavailableProviderResources();
  const providers = [
    supply(ContentWorkspaceRuntimeResource, workspace),
    supply(ChildProcessRuntimeResource, unavailableChildProcess()),
    supply(AgentPluginPackageOutputRuntimeResource, unavailablePackageOutput()),
    supply(VersionedContentRuntimeResource, unavailableVersionedContent()),
    supply(CodexNativeAgentProviderRuntimeResource, nativeProviders.codex),
    supply(ClaudeNativeAgentProviderRuntimeResource, nativeProviders.claude),
    supply(AntigravityNativeAgentProviderRuntimeResource, nativeProviders.antigravity),
  ];
  const pass = Promise.withResolvers<Exit.Exit<void, unknown>>();
  const probe = defineServerLocalPlugin({
    capability: "lifecycle-probe",
    services,
    subscribe: () => Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown),
    run: ({ clients }) =>
      Effect.gen(function* () {
        pass.resolve(yield* Effect.exit(Effect.suspend(() => run(clients.lifecycle))));
      }),
  });
  const app = defineApp({ id: "lifecycle-test", plugins: [probe] });
  const { server } = defineProcessCatalog({ server: { id: "server", roles: ["server"] } });
  const entrypoint = defineEntrypoint({
    id: "probe",
    app,
    process: server,
    profile: defineRuntimeProfile({ id: "local", harnesses: ["local"], providers }),
    identity: {
      app: app.id,
      process: server.id,
      entrypoint: "probe",
      deployment: "fixture",
      source: "test",
    },
  });
  const started = await startApp(entrypoint, {
    sources: { appRoot: process.cwd() },
    integrations: [{ surface: "server/local", harness: createLocalHarness({ id: "local" }) }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 1_000 },
  });
  const deadline = setTimeout(() => pass.reject(new Error("Local pass did not finish")), 8_000);
  try {
    const exit = await pass.promise;
    if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
    assert.deepEqual(released, []);
  } finally {
    clearTimeout(deadline);
    await started.stop();
  }
  assert.deepEqual(released.sort(), providers.map(({ resource }) => resource.id).sort());
}
