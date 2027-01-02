# When a service call needs a durable workflow

Can your app recover by reading the latest state when it starts? Keep the
[local trigger](sdk/local-triggers.md#run-a-service-when-local-state-changes).
For example, a calendar can refresh today's date after a restart.

If each accepted request needs its own progress and retries across restarts,
use an Inngest workflow. For a calendar export, a retry could reuse a saved
report and try delivery again. Your service still needs a way to recognize
a delivery that succeeded just before the worker stopped.

## Find the event and its step

The [one-step example](../../packages/core/sdk/test/fixtures/process-isolation/src/plugins.ts)
uses public Habitat 0.48.0 imports. Follow `workflowPlugin` in that file.
The [test driver](../../packages/core/sdk/test/fixtures/process-isolation.ts)
starts the worker and sends the event for this example.

1. `defineWorkflow` from `@habitat-ai/sdk/plugins/async` associates
   `process-isolation/work` with the workflow `isolation-work`. Habitat
   checks the event data, such as `{ key: "async-initial", hold: false }`, before
   calling `run`.
2. The app defines `read-lease` with `defineAsyncStepEffect` from
   `@habitat-ai/sdk/plugins/async/effect`. The outer function calls
   `stepEffect(context).run(step)`. Only the step callback gets the file
   resource. This example sets `retries: 0`.
3. The [async entry point](../../packages/core/sdk/test/fixtures/process-isolation/async.ts)
   selects the async process and connects `async/workflow` to
   `createInngestHarness` from `@habitat-ai/sdk/runtime/harnesses/inngest`.
   Its [profile](../../packages/core/sdk/test/fixtures/process-isolation/runtime/profiles/local.ts)
   selects the Inngest client provider. The harness needs the `inngest@4.28.0`
   peer. Generating Greeting creates no worker or Inngest deployment.

## See what runs again

In the [retry example](../../packages/core/sdk/test/fixtures/async-runtime.ts),
find `reentry`. The plugin declares `file: useService(service)`. Its first
step calls `context.clients.file.withInvocation({ invocation: undefined }).read()`.
The next step deliberately fails once. This workflow sets `retries: 2`.

Inngest records step results and retries the failed step. It can call
`run` again and return the first step's saved result without repeating the
service call. For a protected write, [check current permission](../system/plugin-invocation.md#workflow)
inside the step that makes the write.

## Check the retry locally

Use a trusted Habitat 0.48.0 **source checkout** with dependencies installed,
Bun 1.5.0 and the native `inngest-cli@1.59.0` binary. The
[check](../../packages/core/runtime/harnesses/project.json) builds dependencies
and starts a temporary Inngest Dev Server and telemetry receiver on macOS or
Linux. Use an isolated environment. The Dev Server's API binds to loopback,
but its Connect ports listen on all interfaces. No cloud account is needed.

Run the following command from the checkout root.

```sh
bunx nx run runtime-harnesses:acceptance:async-native-telemetry
```

A send receipt gives you an event ID. The test uses it to wait for the
completed run. Look for `"proof":"native-async-host"` and inspect `counts.reentry`.
Expect `outer` greater than one, `first: 1`, `retry: 2` and `last: 1`.
The test checks that attempt 0 failed and attempt 1 completed. Look for
`"proof":"native-async"` and a successful exit. This exercises replay on a
running Dev Server. The test disables persistence when that server stops.
