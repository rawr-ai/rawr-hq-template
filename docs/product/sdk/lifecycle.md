# Start and stop an application

## Decide who owns cleanup

At startup, Habitat acquires the selected resources and constructs each
managed service binding from its ready dependencies. Two names for the
same binding reuse one client in that process. Each caller supplies its
own invocation. If startup fails, Habitat releases what it acquired.
On shutdown, Habitat waits for admitted work and its finalizers before
releasing the resources.

Keep `providerFx.acquireRelease` inline for one provider, as in the generated
dictionary. If several providers in one package repeat the same empty release,
put this helper in a private module in that package. It preserves the acquired
value type and the acquisition error type.

```ts
import { providerFx, type ProviderFx } from "@habitat-ai/sdk/runtime/providers/effect";

export function withoutProviderCleanup<A, E>(acquire: ProviderFx<A, E>) {
  return providerFx.acquireRelease({
    acquire,
    release: () => providerFx.succeed(undefined),
  });
}
```

For example, import the helper in the [clock provider](select-providers.md#start-with-one-resource) and replace just its
`build` function with `() => withoutProviderCleanup(providerFx.succeed({ now }))`.
Keep the provider ID, the original `clock` descriptor and the app's selection.
Keep the full plan if it carries `policy` or `telemetry`, or if the provider
owns a handle it must close on rollback or shutdown.

### Cancel a pending start

This entrypoint fragment assumes your selected `entrypoint` and startup
`options`. Install the shutdown handler before starting. Await startup
immediately so a failed start reaches the entrypoint. If the signal arrives
after startup, stop the running process.

```ts
import { isStartAppAbort, startApp } from "@habitat-ai/sdk/app";

const owner = new AbortController();
const closed = Promise.withResolvers<void>();
function shutdown() {
  owner.abort();
  closed.resolve();
}
process.once("SIGTERM", shutdown);
try {
  const live = await startApp(entrypoint, { ...options, signal: owner.signal }).catch(
    (error: unknown) => {
      if (!isStartAppAbort(error) || error.additionalFailure) throw error;
    }
  );
  if (live) {
    await closed.promise;
    await live.stop();
  }
} finally {
  process.off("SIGTERM", shutdown);
}
```

The promise settles after Habitat has joined pending work and cleanup. A
failure observed before cancellation keeps its original identity. If
cancellation wins, `isStartAppAbort` identifies the rejection, even when
another library also uses the name `AbortError`. Its `additionalFailure`
flag reports a separate failure Habitat observed during startup or cleanup.
It carries no underlying cause or signal reason.

A provider that can interrupt a read opts into `policy.acquire.interruptible`
and forwards the **Effect** signal to the read. In this acquisition fragment, `path` is the
file to read. The read returns text and leaves no open lease.

```ts
import { readFile } from "node:fs/promises";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";

const plan = providerFx.acquireRelease({
  acquire: providerFx.tryPromise({
    try: signal => readFile(path, { encoding: "utf8", signal }),
    catch: () => ({ _tag: "InitialStateReadFailed" }) as const,
  }),
  release: () => providerFx.succeed(undefined),
  policy: { acquire: { interruptible: true } },
});
```

By default, acquisition stays protected until the value and its release are
registered. A slow protected acquisition or native mount can delay shutdown.
A provider owns anything it creates before it returns a value. If an
interrupted read needs partial cleanup, join it in a finalizer such as
`Effect.onInterrupt` from `effect`. A detached promise can outlive the start and
its failure cannot be reported by Habitat.

### Defer construction until the value is needed

`providerFx.succeed(make())` evaluates `make()` immediately. Inside `build`,
that call runs when the selected provider builds its plan. To defer it until
acquisition, use [`Effect.sync(() => make())`](https://effect.website/docs/v4/getting-started/creating-effects)
from `effect` for work that cannot throw. For fallible work, use
`providerFx.tryPromise` with a typed failure, as in the [date formatter](select-providers.md#add-a-second-provider-and-service-dependency).

### Close a child process inside the operation that starts it

A provider can supply a reusable [native spawner](https://effect.website/docs/v4/api/effect/process/ChildProcessSpawner).
Start each child in the operation's own [`Effect.scoped`](https://effect.website/docs/v4/resource-management/scope).
Drain stdout and stderr concurrently, applying a separate byte limit to each
before decoding. Set a deadline. Let the scope reap the child on completion,
overflow, timeout or interruption. The spawner stays available for other calls.
Keep arguments and payloads out of diagnostics. Never replay a write whose
outcome is uncertain.
