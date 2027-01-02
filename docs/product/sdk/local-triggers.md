# Refresh a local view

## Run a service when local state changes

Use a local server trigger when a handler needs to run at startup and when
the application signals a change. It can share a service and its locks with
an API or MCP catalogue in the same server process. It needs no route,
connected client or scheduler.

This example keeps the plugin local and lets TypeScript infer its service
map. If you export the plugin from a package, [check the emitted service
map](author-service.md#export-a-topic-another-package-can-typecheck).

Read the UTC date at startup and again when the application signals a change. Save the complete [calendar-local.ts](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/examples/calendar-local.ts) at the root of a Bun 1.5.0 project. Run the commands from that directory. If you typecheck the file, include ES2024 or later for `Promise.withResolvers`, DOM for `EventTarget` and Node types for `import.meta.dirname`.

```sh
bun add --exact @habitat-ai/sdk@0.49.0 effect@4.2.2 \
  @orpc/server@2.0.0-beta.54 @orpc/contract@2.0.0-beta.54 @orpc/effect@2.0.0-beta.54
bun calendar-local.ts
```

Expect two lines in `DD/MM/YYYY` format and then an exit. Both dates normally match. The first read sends two change events while the handler is running. This line tells the queue to retain only the most recent wake.

```ts
const wakes = yield* Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown);
```

Habitat waits for that pass to finish before it starts the next one. To see which part supplies the date, change the clock callback from `() => new Date()` to `() => new Date("2030-04-05T00:00:00Z")`. Both lines now read `05/04/2030`. The service and the trigger stay the same.

Use this queue when each pass reads current state. If every change matters, choose a buffer or persist the work. Keep the listener and its cleanup in `subscribe`. The example waits for the second read and calls `started.stop()` in `finally`. If you remove both simulated events, supply another wake or change that wait. A typed failure also needs another wake to retry.

You can also copy `calendar-local.ts` from `dist/examples/` in the installed SDK.

### Use a real event source

For a live source, replace the simulated events with your producer.
Replace the demo's list of dates with the update operation. Wait for host
shutdown instead of the second read and keep `started.stop()` in `finally`.
Otherwise the first real refresh could stop the process.

Return the dequeue only after the subscription is listening. Each item requests
another read of current state. The driver discards both the item and the
handler's return value. Supply your own trusted invocation to
`withInvocation` when the service expects one. Each pass gets fresh clients.
Keep the listener and its cleanup in `subscribe`. When interactive callers
also borrow the feed, [let the provider own the shared producer](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/shared-local-runtime.ts)
and give each borrower a separate subscription.

The local harness reports liveness after subscription and readiness after
the first successful pass. A typed error adds a warning until a pass succeeds.
The app supplies the next wake. A closed queue, a defect or an unexpected
driver exit fails both probes. Use [`Queue.shutdown`](https://effect.website/docs/v4/api/effect/Queue#shutdown)
to interrupt a held pass on immediate source loss. Graceful queue closure
can let a held pass finish. The driver refuses further passes on a closing
source. On process stop, Habitat cancels and joins active local work before
unsubscribing and releasing providers.

For work that must survive a restart, see [when to use a durable workflow](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/workflows.md).
