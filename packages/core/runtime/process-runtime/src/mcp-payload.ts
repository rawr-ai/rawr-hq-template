import { Cause, Context, Effect, Exit, Fiber, Layer, Logger, Runtime } from "effect";

import type { ServerMcpRegistrations } from "../../definition/src/server-mcp-plugin";
import {
  type RuntimeServerMcpSource,
  readSelectedServerMcpRuntime,
} from "../../derivation/src/server-source";
import type { ProvisionedProcess } from "../../substrate/effect/src/provisioned-process";
import {
  type Continuation,
  type InvocationGroup,
  type InvocationTracker,
  invocationContinuationContext,
} from "./invocation-tracker";
import type { BoundServiceBindingMap } from "./surface-adapter";

export interface McpMountPayload {
  readonly kind: "server/mcp";
  serve(
    host: (registrations: ServerMcpRegistrations) => Effect.Effect<void, unknown>,
    signal: AbortSignal
  ): Promise<void>;
}

interface HttpExchange {
  groupFor(mount: InvocationGroup, admission: InvocationTracker): InvocationGroup;
  owns(mount: InvocationGroup, continuation: Continuation | undefined): boolean;
}

const httpExchange = Context.Reference<HttpExchange | undefined>(
  "habitat/process-runtime/mcp-http-exchange",
  { defaultValue: () => undefined }
);

/** Bind on the first native handler. A protocol-only request may have none. */
export function createMcpHttpExchange() {
  let binding: { mount: InvocationGroup; group: InvocationGroup } | undefined;
  let drain: Promise<void> | undefined;
  const context = httpExchange.context({
    groupFor(mount, admission) {
      if (drain || (binding && binding.mount !== mount))
        throw new TypeError("MCP exchange is closed or belongs to another mount.");
      // The attachment joins its exchanges before releasing this mount.
      binding ??= { mount, group: admission.group() };
      return binding.group;
    },
    owns(mount, continuation) {
      return binding?.mount === mount && binding.group.owns(continuation);
    },
  });
  return {
    context,
    closeAndDrain() {
      drain ??= binding?.group.closeAndDrain() ?? Promise.resolve();
      return drain;
    },
  };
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
  readonly clients: BoundServiceBindingMap;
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
                  const continuation = admission.captureContinuation();
                  const exchange = Fiber.getCurrent()?.getRef(httpExchange);
                  const active = exchange
                    ? exchange.owns(handlers, continuation)
                    : handlers.owns(continuation);
                  if (!active)
                    throw new TypeError("Bind a service invocation inside an active MCP handler.");
                  return client.withInvocation(args);
                },
              }),
            ])
          )
        );
        const program = Effect.gen(function* () {
          if (signal.aborted) return;
          const { middleware, McpErrorBase } = readSelectedServerMcpRuntime(source);
          const admissionLayer = middleware((effect) =>
            Effect.acquireUseRelease(
              Effect.try({
                try: () => {
                  signal.throwIfAborted();
                  const exchange = Fiber.getCurrent()?.getRef(httpExchange);
                  return (exchange?.groupFor(handlers, admission) ?? handlers).acquire();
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
