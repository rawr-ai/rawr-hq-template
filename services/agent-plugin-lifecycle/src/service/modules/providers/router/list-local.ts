import { NativeLocalPluginListSchema } from "@habitat-ai/resource-native-agent-provider";
import { Effect, Result } from "effect";
import { Value } from "typebox/value";
import { hasCanonicalProviderHomes } from "../model/policy/disposable-root";
import { module } from "../module";

/** Read one home without release selection, a second probe or a convergence decision. */
export const listLocal = module.listLocal.effect(function* ({ context, errors, input }) {
  const { target } = input;
  if (!hasCanonicalProviderHomes([target])) {
    return yield* Effect.fail(
      errors.BAD_REQUEST({ message: "Expected a canonical non-root absolute path" })
    );
  }
  const { provider, home } = target;
  const read = yield* Effect.result(context.nativeProviders[provider].listLocalPlugins({ home }));
  if (
    Result.isSuccess(read) &&
    Value.Check(NativeLocalPluginListSchema, read.success) &&
    read.success.provider === provider
  ) {
    return { schemaVersion: 1, ...read.success } as const;
  }
  const code = Result.isFailure(read) ? read.failure.reason : "ProtocolFailed";
  return {
    schemaVersion: 1,
    provider,
    scope: "local",
    remote: "not-checked",
    coverage: "unavailable",
    marketplaces: [],
    registrations: [],
    issues: [{ code, marketplace: null, name: null }],
  } as const;
});
