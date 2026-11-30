import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { Effect } from "effect";
import { AntigravityNativeAgentProviderRuntimeResource } from "../../runtime.js";
import { makeNodeAntigravityNativeAgentProviderResource } from "./index.js";

/** Acquire a fresh capability factory without opening any caller-selected workspace or home. */
export function defineNodeAntigravityNativeAgentProviderRuntimeProvider() {
  return defineRuntimeProvider({
    id: "native-agent-provider.antigravity.antigravity-effect-platform-node",
    title: "Antigravity native agent provider (antigravity-effect-platform-node)",
    provides: AntigravityNativeAgentProviderRuntimeResource,
    requires: [],
    build: () =>
      providerFx.acquireRelease({
        acquire: Effect.sync(() => makeNodeAntigravityNativeAgentProviderResource()),
        // Native handles and mutations belong to the invoked operation's scope.
        release: () => Effect.void,
      }),
  });
}
