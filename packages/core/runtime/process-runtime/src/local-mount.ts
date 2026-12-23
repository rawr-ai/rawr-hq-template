import { Cause, Context, Effect, Exit, Fiber, Logger, type Queue } from "effect";
import type { RuntimeResourceMap } from "../../definition/src/provider";
import type { ServerLocalSubscribe } from "../../definition/src/server-local-plugin";
import type { ProvisionedProcess } from "../../substrate/effect/src/provisioned-process";
import type { CompiledExecutableBoundary } from "./execution-registry";
import type { ProcessExecutionRuntime } from "./execution-runtime";
import type { Continuation, InvocationTracker } from "./invocation-tracker";

export interface LocalMountPayload {
  readonly kind: "server/local";
  serve(
    host: (
      wakes: Queue.Dequeue<unknown, unknown>,
      pass: Effect.Effect<boolean, unknown>,
      closing: AbortSignal
    ) => Effect.Effect<void, unknown>,
    signal: AbortSignal
  ): Promise<void>;
}

type Boundary = CompiledExecutableBoundary<unknown, unknown, unknown, unknown>;
export type LocalMount = (boundary: Boundary, subscribe: ServerLocalSubscribe) => LocalMountPayload;

/** Commit the complete mounted set, or retire a dormant owner on rollback. */
export function createLocalLifetime() {
  const start = Promise.withResolvers<void>();
  const controller = new AbortController();
  return {
    active: start.promise,
    activate: () => start.resolve(),
    signal: controller.signal,
    close() {
      controller.abort();
      start.resolve();
    },
  };
}

export function createLocalMount(input: {
  readonly lifetime: ReturnType<typeof createLocalLifetime>;
  readonly admission: InvocationTracker;
  readonly managedRuntime: ProvisionedProcess["managedRuntime"];
  readonly resources: (lease: Continuation) => RuntimeResourceMap;
  readonly execution: ProcessExecutionRuntime;
}): LocalMount {
  const { lifetime, admission, managedRuntime, resources, execution } = input;
  return (boundary, subscribe) => {
    let used = false;
    return Object.freeze<LocalMountPayload>({
      kind: "server/local",
      async serve(host, owner) {
        if (used) throw new TypeError("A local subscription already has an owner.");
        used = true;
        const signal = AbortSignal.any([owner, lifetime.signal]);
        await lifetime.active;
        if (signal.aborted) return;
        // This lease keeps subscription resources valid through cleanup. It is never
        // the parent of a pass. Each request enters the ordinary execution runtime.
        await admission.run(async (mount) => {
          // An interrupted callback cannot resume its caller. Preserve defects from
          // the joined invocation even when the driver is already unwinding.
          let defect = false;
          const pass = Effect.callback<boolean, unknown>((resume, cancel) => {
            admission.assertAdmission(mount);
            if (signal.aborted) return resume(Effect.interrupt);
            const pending = execution
              .executeExit({
                boundary,
                invocation: {
                  input: undefined,
                  context: {},
                  signal: AbortSignal.any([signal, cancel]),
                },
              })
              .then(
                (exit) => {
                  if (Exit.isSuccess(exit)) return resume(Effect.succeed(true));
                  const { cause } = exit;
                  if (Cause.hasFails(cause) && !Cause.hasDies(cause) && !Cause.hasInterrupts(cause))
                    return resume(Effect.succeed(false));
                  if (Cause.hasDies(cause)) defect = true;
                  resume(Effect.failCause(cause));
                },
                (error) => {
                  defect = true;
                  resume(Effect.die(error));
                }
              );
            // Effect aborts cancel before cleanup. Join the actual invocation and its finalizers.
            return Effect.promise(() => pending);
          });
          const program = Effect.scoped(
            Effect.gen(function* () {
              const wakes = yield* subscribe({ resources: resources(mount) });
              // Join the entire host fiber, including interrupted race participants,
              // before the subscription can release its resources.
              const driver = yield* Effect.forkScoped(host(wakes, pass, signal));
              yield* Fiber.join(driver);
            })
          );
          const exit = await managedRuntime.runExit(
            Effect.updateContext(program, Context.pick(Logger.LogToStderr)),
            { signal }
          );
          if (
            defect ||
            !signal.aborted ||
            (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause))
          )
            throw new Error("Local subscription or handler stopped unexpectedly.");
        });
      },
    });
  };
}
