import { defineServerLocalPlugin } from "@habitat-ai/sdk/plugins/server/local";
import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";
import { Effect, Queue, Stream } from "effect";

if (false) {
  const subscription = Queue.sliding<void>(1);
  const options = {
    capability: "reconcile",
    services: {},
    subscribe: () => subscription,
    run: () => Effect.void,
  } as const;
  const local = defineServerLocalPlugin({ ...options, instance: "fixture" });
  local.role satisfies "server";
  local.surface satisfies "server/local";
  local.capability satisfies "reconcile";
  local.instance satisfies "fixture" | undefined;
  createLocalHarness({ id: "local" });

  defineServerLocalPlugin({
    ...options,
    // @ts-expect-error A subscribe callback receives resources only.
    subscribe: ({ clients }) => subscription,
  });
  defineServerLocalPlugin({
    ...options,
    // @ts-expect-error A native stream does not establish an active subscription.
    subscribe: () => Effect.succeed(Stream.empty),
  });
  defineServerLocalPlugin({
    ...options,
    // Only wake and settlement matter. No conversion of an existing queue or result is needed.
    subscribe: () => Queue.sliding<string>(1),
    run: () => Effect.succeed("value"),
  });
  defineServerLocalPlugin({
    ...options,
    // @ts-expect-error The local caller never transports queue elements into the invocation.
    run: ({ wake }) => Effect.void,
  });
  defineServerLocalPlugin({
    ...options,
    run({ clients }) {
      // @ts-expect-error Only declared service clients are available.
      void clients.writer;
      return Effect.void;
    },
  });
}
