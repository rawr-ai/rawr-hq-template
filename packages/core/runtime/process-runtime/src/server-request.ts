import { isSpanContextValid, context as otelContext, trace } from "@opentelemetry/api";
import type { WithEffectContext } from "@orpc/effect";
import { ORPCError, ValidationError } from "@orpc/server";
import type { StandardHandlerOptions } from "@orpc/server/standard";
import { isAsyncIteratorObject } from "@orpc/shared";
import { Cause, Context, Effect, Exit, Logger } from "effect";

import type { CompiledSurfacePlan } from "../../compiler/src/compiled-process-plan";
import type { RuntimeLaunchIdentity } from "../../definition/src/app";
import type { RuntimeObservationPort } from "../../definition/src/observation";
import type {
  RuntimeServerWebSocket,
  ServerPluginContext,
  ServerWebSocketContext,
  ServerWebSocketOpenContext,
} from "../../definition/src/plugin";
import type { RuntimeResourceMap } from "../../definition/src/provider";
import type {
  WorkflowDispatchers,
  WorkflowDispatcherUses,
} from "../../definition/src/workflow-dispatcher-use";
import {
  type Continuation,
  type InvocationGroup,
  type InvocationTracker,
  invocationContinuationContext,
} from "./invocation-tracker";
import { withNativeEffectTracing } from "./native-effect-tracing";
import type { BoundServiceBindingMap } from "./surface-adapter";

export type NativeServerRequestContext = ServerPluginContext;

export type NativeSocketContext = ServerWebSocketContext & { readonly connection?: unknown };
type ProcedureInterceptor<C extends object> = NonNullable<
  StandardHandlerOptions<C>["clientInterceptors"]
>[number];

export interface NativeServerRequestAssembly {
  admitSocket(
    verify: RuntimeServerWebSocket["admit"],
    request: Request,
    signal: AbortSignal
  ): Promise<Response | { context: NativeSocketContext; handoff?: string }>;
  openSocket(
    open: NonNullable<RuntimeServerWebSocket["open"]>,
    peer: Pick<ServerWebSocketOpenContext, "caller" | "signal" | "withdraw">,
    callsDrained: Promise<void>,
    handoff?: string
  ): { ready: Promise<{ connection: unknown }>; done: Promise<void> };
  readonly socketProcedure: ProcedureInterceptor<NativeSocketContext>;
  context(request: Request): NativeServerRequestContext;
  readonly clientInterceptors: NonNullable<
    StandardHandlerOptions<NativeServerRequestContext>["clientInterceptors"]
  >;
}

/** The native procedure boundary, before serialization, retains returned streams on its own lease. */
export function createNativeServerRequestAssembly(input: {
  readonly runSocket: (
    program: Effect.Effect<void, unknown>,
    options: { signal: AbortSignal }
  ) => Promise<Exit.Exit<void, unknown>>;
  readonly identity: RuntimeLaunchIdentity;
  readonly surface: CompiledSurfacePlan;
  readonly admission: InvocationTracker;
  readonly capabilities: (continuation?: Continuation) => {
    readonly clients: BoundServiceBindingMap;
    readonly resources: RuntimeResourceMap;
    readonly workflows?: WorkflowDispatchers<WorkflowDispatcherUses>;
  };
  readonly observation?: RuntimeObservationPort;
}): NativeServerRequestAssembly {
  const base = input.capabilities();
  return Object.freeze<NativeServerRequestAssembly>({
    context(request) {
      input.admission.assertOpen();
      return { request, workflows: Object.freeze({}), ...base, "effect/context": Context.empty() };
    },
    clientInterceptors: [(options) => input.admission.run((lease) => invoke(options, lease))],
    async admitSocket(verify, request, signal) {
      // A refused upgrade still owns its HTTP body through reader cancellation.
      const result = await input.admission.run(async () => verify(request, signal), undefined, {
        responseBody: true,
      });
      if (result instanceof Response) return result;
      const caller = result?.caller;
      if (signal.aborted || typeof caller !== "object" || caller === null)
        return new Response(null, { status: 403 });
      const supplied = "handoff" in result;
      const handoff = supplied ? result.handoff : undefined;
      if (supplied && typeof handoff !== "string") return new Response(null, { status: 403 });
      input.admission.assertOpen();
      return {
        context: {
          caller: snapshotCaller(caller),
          workflows: Object.freeze({}),
          ...base,
          "effect/context": Context.empty(),
        },
        handoff,
      };
    },
    openSocket(open, peer, callsDrained, handoff) {
      let owner: InvocationGroup;
      try {
        owner = input.admission.group();
      } catch (error) {
        // Process admission closed between upgrade and native open.
        return { ready: Promise.reject(error), done: Promise.resolve() };
      }
      const ready = Promise.withResolvers<{ connection: unknown }>();
      const { signal } = peer;
      function acquire(lease: Continuation) {
        const evidence = handoff;
        handoff = undefined;
        return open({
          ...peer,
          workflows: Object.freeze({}),
          ...input.capabilities(lease),
          ...(evidence === undefined ? {} : { handoff: evidence }),
        });
      }
      async function serve(lease: Continuation) {
        // Install the peer in the host before an authored withdrawal can run.
        await Promise.resolve();
        if (signal.aborted) return;
        const program = Effect.gen(function* () {
          const connection = yield* acquire(lease);
          // Calls may still use this value in their finalizers. Publish only
          // once their drain is protected against interruption.
          yield* Effect.uninterruptible(
            Effect.promise(() => {
              if (!signal.aborted) ready.resolve({ connection });
              return callsDrained;
            })
          );
        }).pipe(
          // A failed acquisition closes the peer even if rollback is still running.
          Effect.onError((cause) => Effect.sync(() => ready.reject(Cause.squash(cause)))),
          Effect.scoped,
          Effect.updateContext((context: Context.Context<never>) =>
            Context.merge(
              Context.pick(Logger.LogToStderr)(context),
              invocationContinuationContext(lease)
            )
          )
        );
        const exit = await input.runSocket(program, { signal });
        if (Exit.isFailure(exit) && Cause.hasDies(exit.cause)) throw Cause.squash(exit.cause);
      }
      // Scoped watchers must be interrupted before joining their native descendants.
      const done = owner.run(serve).finally(owner.closeAndDrain);
      void done.then(() => ready.reject(signal.reason), ready.reject);
      return { ready: ready.promise, done };
    },
    async socketProcedure(options) {
      options.signal?.throwIfAborted();
      const group = input.admission.group();
      try {
        return await group.run(async (lease) => {
          let result: unknown;
          try {
            result = await invoke(options, lease, options.signal);
          } catch (error) {
            // The native output validator can reject a stream before returning it.
            if (
              error instanceof ORPCError &&
              error.code === "INTERNAL_SERVER_ERROR" &&
              error.cause instanceof ValidationError
            )
              await discardStream(error.cause.invalidData);
            throw error;
          }
          // Release a stream before the tracker can hand its lease to a reader.
          if (await discardStream(result)) throw new ORPCError("INTERNAL_SERVER_ERROR");
          return result;
        });
      } finally {
        // A cancelled service call may still be running its own finalizer.
        await group.closeAndDrain();
      }
    },
  });

  async function invoke<C extends NativeServerRequestContext | NativeSocketContext>(
    { next, ...options }: Parameters<ProcedureInterceptor<C>>[0],
    lease: Continuation,
    socketSignal?: AbortSignal
  ) {
    const nativeSpan = trace.getSpan(otelContext.active())?.spanContext();
    let traceId =
      nativeSpan !== undefined && isSpanContextValid(nativeSpan) ? nativeSpan.traceId : undefined;
    let nativeEffect:
      | {
          readonly typedFailure: boolean;
          readonly defect: boolean;
          readonly interrupted: boolean;
        }
      | undefined;
    const wrap: NonNullable<WithEffectContext<never>["effect/wrap"]> = (program, { kind }) => {
      // Native input validation can outlive cancellation of a socket call.
      if (socketSignal?.aborted) return Effect.interrupt;
      if (kind !== "handler") return program;
      return withNativeEffectTracing(
        Effect.gen(function* () {
          const span = yield* Effect.orDie(Effect.currentSpan);
          if (
            isSpanContextValid({
              traceId: span.traceId,
              spanId: span.spanId,
              traceFlags: span.sampled ? 1 : 0,
            })
          )
            traceId = span.traceId;
          return yield* program.pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => {
                nativeEffect = Object.freeze({
                  typedFailure: Exit.isFailure(exit) && Cause.hasFails(exit.cause),
                  defect: Exit.isFailure(exit) && Cause.hasDies(exit.cause),
                  interrupted: Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause),
                });
              })
            )
          );
        }),
        "server.operation",
        {
          "habitat.app": input.identity.app,
          "habitat.process": input.identity.process,
          "habitat.surface": input.surface.surfacePlanId,
          "rpc.method": options.path.join("."),
        }
      );
    };
    function publish(outcome: "returned" | "rejected", error?: unknown): void {
      try {
        const result: unknown = input.observation?.publish({
          phase: "observation",
          boundary: "runtime-process-runtime",
          kind: "server.procedure.settled",
          correlationId: input.identity.process,
          payload: Object.freeze({
            identity: input.identity,
            surfacePlanId: input.surface.surfacePlanId,
            path: Object.freeze([...options.path]),
            outcome,
            ...(error instanceof ORPCError ? { errorCode: error.code } : {}),
            ...(nativeEffect === undefined ? {} : { nativeEffect }),
            ...(traceId === undefined ? {} : { traceId }),
          }),
        });
        // Observers do not join the product invocation or replace its native outcome.
        void Promise.resolve(result).catch(() => undefined);
      } catch {
        // Product output, error identity, and native cleanup remain authoritative.
      }
    }
    try {
      const output = await next({
        ...options,
        context: {
          ...options.context,
          ...input.capabilities(lease),
          "effect/context": invocationContinuationContext(lease),
          "effect/wrap": wrap,
        },
      });
      // This is procedure return, not a claim that a returned stream has drained.
      publish("returned");
      return output;
    } catch (error) {
      publish("rejected", error);
      throw error;
    }
  }
}

// Copy once at admission. A verifier can reuse its own session object across connections.
function snapshotCaller(caller: object) {
  const snapshot = structuredClone(caller);
  function freeze(value: unknown): void {
    if (value === null || typeof value !== "object" || Object.isFrozen(value)) return;
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)
      throw new TypeError("WebSocket caller claims must be plain data.");
    Object.freeze(value);
    for (const field of Object.values(value)) freeze(field);
  }
  freeze(snapshot);
  return snapshot;
}

/** Native oRPC streams own their own cleanup, including upstream cancellation. */
export async function discardStream(value: unknown): Promise<boolean> {
  if (value instanceof ReadableStream) {
    await value.cancel();
    return true;
  }
  if (isAsyncIteratorObject(value)) {
    await value.return?.();
    return true;
  }
  return false;
}
