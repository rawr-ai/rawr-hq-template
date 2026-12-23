import { Cause, type Context, Effect, Exit, Layer, Logger, ManagedRuntime } from "effect";

import {
  createProviderLifecycleLayer,
  type ProviderLifecycleInput,
  type ProvisionedResourceValues,
} from "./provider-lifecycle";

export interface ManagedRuntimeHandle<TResources> {
  readonly kind: "managed-runtime.handle";
  readonly processId: string;
  readonly context: Context.Context<TResources>;
  run<A, E>(
    effect: Effect.Effect<A, E, TResources>,
    options?: { readonly signal?: AbortSignal }
  ): Promise<A>;
  runExit<A, E>(
    effect: Effect.Effect<A, E, TResources>,
    options?: { readonly signal?: AbortSignal }
  ): Promise<Exit.Exit<A, E>>;
  dispose(): Promise<void>;
}

export async function createManagedRuntimeHandle(
  input: ProviderLifecycleInput
): Promise<ManagedRuntimeHandle<ProvisionedResourceValues>> {
  const { startup } = input;
  startup?.checkpoint();
  const providers = createProviderLifecycleLayer(input);
  const runtime = ManagedRuntime.make(
    input.logToStderr
      ? providers.pipe(Layer.provideMerge(Layer.succeed(Logger.LogToStderr, true)))
      : providers
  );
  const signal = startup?.signal;
  let closing: Promise<Exit.Exit<void>> | undefined;
  const close = () => {
    // A provider may abort synchronously while using an earlier dependency.
    // Let that callback return before the native scope starts to close.
    closing ??= Promise.resolve().then(() => Effect.runPromiseExit(runtime.disposeEffect));
    return closing;
  };
  const interrupt = () => {
    if (startup?.signal?.aborted) void close();
  };
  signal?.addEventListener("abort", interrupt);
  try {
    // Observe the build independently. Interrupting only this waiter can lose
    // a dying partial finalizer, even when closing the runtime succeeds.
    const result = await Effect.runPromiseExit(runtime.contextEffect);
    if (Exit.isFailure(result) || closing) {
      if (
        Exit.isFailure(result) &&
        (!startup?.signal?.aborted || !Cause.hasInterruptsOnly(result.cause))
      ) {
        startup?.failed();
      }
      const disposal = await close();
      if (Exit.isFailure(disposal)) startup?.failed();
      startup?.checkpoint();
      if (Exit.isFailure(result)) throw Cause.squash(result.cause);
    }
    const context = result.value;
    // Native disposal prevents provisioning from being retried after a successful force.
    // Retain its methods and fiber ownership; narrow only this private, proven-ready typestate.
    const ready = runtime as ManagedRuntime.ManagedRuntime<ProvisionedResourceValues, never>;
    return Object.freeze({
      kind: "managed-runtime.handle",
      processId: input.processId,
      context,
      run: <A, E>(
        effect: Effect.Effect<A, E, ProvisionedResourceValues>,
        options?: { readonly signal?: AbortSignal }
      ) => ready.runPromise(effect, options),
      runExit: <A, E>(
        effect: Effect.Effect<A, E, ProvisionedResourceValues>,
        options?: { readonly signal?: AbortSignal }
      ) => ready.runPromiseExit(effect, options),
      dispose: () => runtime.dispose(),
    });
  } finally {
    signal?.removeEventListener("abort", interrupt);
  }
}
