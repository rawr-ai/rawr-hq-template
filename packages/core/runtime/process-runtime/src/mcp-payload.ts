import { Cause, Context, Effect, Exit, Layer, Logger, Runtime } from "effect";

import type { ServerMcpRegistrations } from "../../definition/src/server-mcp-plugin";
import {
  type RuntimeServerMcpSource,
  readSelectedServerMcpRuntimeLoader,
} from "../../derivation/src/server-source";
import type { ProvisionedProcess } from "../../substrate/effect/src/provisioned-process";
import {
  type Continuation,
  type InvocationTracker,
  invocationContinuationContext,
} from "./invocation-tracker";

export interface McpMountPayload {
  readonly kind: "server/mcp";
  serve(
    host: (registrations: ServerMcpRegistrations) => Effect.Effect<void, unknown>,
    signal: AbortSignal
  ): Promise<void>;
}

type McpCapabilities = Parameters<RuntimeServerMcpSource["register"]>[0];

function isExpectedInterruption(cause: Cause.Cause<unknown>, signal: AbortSignal): boolean {
  return (
    Cause.hasInterruptsOnly(cause) &&
    (signal.aborted ||
      cause.reasons.every(
        (reason) =>
          Context.getOrUndefined(Cause.reasonAnnotations(reason), Runtime.InterruptExitCode) === 0
      ))
  );
}

export function createMcpMountPayload(input: {
  readonly source: RuntimeServerMcpSource;
  readonly clients: McpCapabilities["clients"];
  readonly resources: (continuation: Continuation) => McpCapabilities["resources"];
  readonly admission: InvocationTracker;
  readonly managedRuntime: ProvisionedProcess["managedRuntime"];
}): McpMountPayload {
  const { source, clients, resources, admission, managedRuntime } = input;
  return Object.freeze<McpMountPayload>({
    kind: "server/mcp",
    serve(host, signal) {
      if (signal.aborted) return Promise.resolve();
      return admission.run(async (mount) => {
        const handlers = admission.group();
        // Binding captures the caller's continuation. A catalogue outlives every caller.
        const handlerClients = Object.freeze(
          Object.fromEntries(
            Object.entries(clients).map(([name, client]) => [
              name,
              Object.freeze({
                ...client,
                withInvocation(args: Parameters<typeof client.withInvocation>[0]) {
                  if (!handlers.owns(admission.captureContinuation()))
                    throw new TypeError("Bind a service invocation inside an active MCP handler.");
                  return client.withInvocation(args);
                },
              }),
            ])
          )
        );
        const program = Effect.gen(function* () {
          const { middleware, McpErrorBase } = yield* Effect.tryPromise({
            try: () => readSelectedServerMcpRuntimeLoader(source)(),
            catch: (error) => error,
          });
          const admissionLayer = middleware((effect) =>
            Effect.acquireUseRelease(
              Effect.try({
                try: () => {
                  signal.throwIfAborted();
                  return handlers.acquire();
                },
                catch: () =>
                  new McpErrorBase({
                    code: -32000,
                    message: "Process invocation admission is closed.",
                  }),
              }),
              (lease) =>
                Effect.provideContext(
                  Effect.scoped(effect),
                  invocationContinuationContext(lease.continuation)
                ),
              (lease) => Effect.sync(lease.release)
            )
          ).layerGlobal;
          // Registration cleanup can read selected resources until the mount settles.
          const registrations = source.register(
            Object.freeze({ clients: handlerClients, resources: resources(mount) })
          );
          const registrationLayer: unknown = registrations;
          if (!Layer.isLayer(registrationLayer))
            throw new TypeError("Server MCP registration must return a native Effect layer.");
          // Install admission after authored global middleware so it wraps the whole handler.
          yield* host(admissionLayer.pipe(Layer.provide(registrations)));
        });
        try {
          // Start the native transport in the owned runtime with only its own services.
          const exit = await managedRuntime.runExit(
            Effect.updateContext(program, () => Context.make(Logger.LogToStderr, true)),
            { signal }
          );
          if (Exit.isFailure(exit) && !isExpectedInterruption(exit.cause, signal))
            throw Cause.squash(exit.cause);
        } finally {
          await handlers.closeAndDrain();
        }
      });
    },
  });
}
