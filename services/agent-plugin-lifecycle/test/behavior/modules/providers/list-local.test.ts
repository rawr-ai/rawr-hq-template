import type {
  NativeAgentProviderResources,
  NativeLocalPluginList,
} from "@habitat-ai/resource-native-agent-provider";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import {
  createLifecycleTestClient,
  testInvocation,
  unavailableProviderResources,
} from "../../../support/service/client";

const target = { provider: "claude", home: "/tmp/explicit-home" } as const;
const empty: NativeLocalPluginList = {
  provider: target.provider,
  scope: "local",
  remote: "not-checked",
  coverage: "complete",
  marketplaces: ["a"],
  registrations: [],
  issues: [],
};

function fixture(read: NativeAgentProviderResources["claude"]["listLocalPlugins"]) {
  const { nativeProviders } = unavailableProviderResources();
  const listLocalPlugins = vi.fn(read);
  const client = createLifecycleTestClient({
    nativeProviders: {
      ...nativeProviders,
      claude: { ...nativeProviders.claude, listLocalPlugins },
    },
  });
  return { client, listLocalPlugins };
}

it("keeps separate native scopes, disabled state and incomplete observations", async () => {
  const row = {
    name: "calendar",
    marketplace: "a",
    origin: "marketplace",
    enabled: false,
    version: null,
  } as const;
  const partial: NativeLocalPluginList = {
    ...empty,
    coverage: "partial",
    issues: [{ code: "CommandTimedOut", marketplace: "b", name: null }],
  };
  const observed: NativeLocalPluginList = {
    ...partial,
    registrations: [
      { ...row, scope: "user" },
      { ...row, scope: "project", enabled: null },
    ],
  };
  for (const result of [empty, partial, observed]) {
    const { client, listLocalPlugins } = fixture(() => Effect.succeed(result));
    await expect(client.providers.listLocal({ target }, testInvocation)).resolves.toEqual({
      schemaVersion: 1,
      ...result,
    });
    expect(listLocalPlugins.mock.calls).toEqual([[{ home: target.home }]]);
  }
});

it("reports a queue timeout once without exposing diagnostics or the home", async () => {
  const { client, listLocalPlugins } = fixture(() =>
    Effect.fail({
      _tag: "NativeAgentProviderFailure",
      provider: "claude",
      operation: "acquire",
      commandPhase: "not-started",
      reason: "CommandTimedOut",
      path: target.home,
      detail: "private provider output",
    })
  );
  await expect(client.providers.listLocal({ target }, testInvocation)).resolves.toEqual({
    ...empty,
    schemaVersion: 1,
    coverage: "unavailable",
    marketplaces: [],
    issues: [{ code: "CommandTimedOut", marketplace: null, name: null }],
  });
  expect(listLocalPlugins).toHaveBeenCalledTimes(1);
});

it("turns a malformed native response into an unavailable report", async () => {
  const { client } = fixture(() => Effect.succeed(null as unknown as NativeLocalPluginList));
  await expect(client.providers.listLocal({ target }, testInvocation)).resolves.toMatchObject({
    coverage: "unavailable",
    issues: [{ code: "ProtocolFailed" }],
  });
});

it("rejects noncanonical homes before observation and refuses another provider's evidence", async () => {
  const { client, listLocalPlugins } = fixture(() =>
    Effect.succeed({ ...empty, provider: "codex" })
  );
  await expect(
    client.providers.listLocal({ target: { ...target, home: "/tmp/../a" } }, testInvocation)
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(listLocalPlugins).not.toHaveBeenCalled();
  await expect(client.providers.listLocal({ target }, testInvocation)).resolves.toMatchObject({
    provider: "claude",
    coverage: "unavailable",
    issues: [{ code: "ProtocolFailed" }],
  });
});
