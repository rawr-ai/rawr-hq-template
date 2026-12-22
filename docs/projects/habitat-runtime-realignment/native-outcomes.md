# Service, command and process outcomes

[HAB-118](https://linear.app/mateic/issue/HAB-118) reproduced a status
command that exits 1 after a successful execution. The service fails with a
declared refusal. The command catches the same error, returns
`Effect.succeed(1)` and passes 1 to its presenter. The presenter sets
`process.exitCode`. Each span describes the operation that owns it, as in
[OpenTelemetry's error guidance](https://opentelemetry.io/docs/specs/semconv/general/recording-errors/).

| Service body | Command Effect | Presented value | Shell exit | Service → execution status |
| --- | --- | --- | --- | --- |
| Returns 0 | Returns 0 | 0 | 0 | UNSET → UNSET |
| Returns 1 | Returns 1 | 1 | 1 | UNSET → UNSET |
| Typed refusal, caught | Returns 1 | 1 | 1 | ERROR → UNSET |
| Same refusal, propagated | Fails | Skipped | 1 | ERROR → ERROR |
| Defect | Fails | Skipped | 1 | ERROR → ERROR |
| Interrupts itself | Fails | Skipped | 1 | UNSET → ERROR |

These are observations on the released 0.16.1 pair. This
[example Oclif application](../../../apps/habitat/test/fixtures/telemetry-outcomes/process.mjs)
chooses exit 1 for rejected commands. The last two rows cross a Promise
boundary. The calling Effect sees a rejected call even though the service's
own cause distinguishes a defect from interruption. Record cause flags where
the work runs. An absent span leaves status unknown. `UNSET` here means the
receiver actually saw a span with that status.

## Use one process provider

Use the [demand and profile](OBSERVABILITY.md#a-process-and-a-procedure). Declare the
demand on the selected plugin and supply `telemetry` from the matching
profile source. The example binds only loopback receivers and selects
the same provider for traces, metrics and logs.

- For the short command, parse first, mount the process, invoke the command
  and present only a returned value. Await [Oclif finalization](https://oclif.io/docs/error_handling/)
  before stopping the runtime in `finally`.
- For the long-lived host, mount once and reuse the resource across
  invocations. Stop it at host shutdown. The service chooses the fields it
  may disclose. The host owns correlation and the release deadline.

The [non-streaming oRPC check](../../../apps/habitat/test/fixtures/telemetry-outcomes/procedure.mjs)
captures the local Effect exit and the procedure return or rejection
separately. The caller carries one invocation across a retry and assigns
a new attempt and event identity independent of tracing.
Each call records the active handler at entry. The check pairs its parent
span with the log at settlement, so concurrent calls cannot trade records.
The first settlement freezes the allowed fields before invoking an optional
observer. A direct field and a request-scoped EVLog context produced the
same five records at the same sink. Use the direct field. EVLog serves only as
an enrichment control.
Both paths send finite numbers and booleans through the process logger.
All example keys are local to this test.

An abort request alone leaves completion unknown. The test waits for entry,
holds cleanup, then checks an interrupted exit and the original rejection.
Streams require separate completion evidence. For Inngest, distinguish a
function re-entry from a step attempt. The [native test](../../../packages/core/sdk/test/fixtures/async-runtime.ts)
checks a failed attempt followed by success and a [cancelled run](https://www.inngest.com/docs/features/inngest-functions/cancellation)
that stays cancelled after its running step finishes. The same host completes
another run before shutdown so it can detect an unexpected re-entry.

## Reproduce the checks

Run from the repository root with Bun 1.5.0 and Node 24.19.0. The first run
needs only the released pair. The optional comparison adds EVLog to this
temporary consumer. Each child must report its result and exit on its own.

```sh
proof="$PWD/apps/habitat/test/fixtures/telemetry-outcomes/verify.mjs"
consumer=$(mktemp -d) &&
printf 'Consumer directory %s\n' "$consumer" &&
(
  set -eu
  cd "$consumer"
  printf '%s\n' '{"name":"outcome-check","private":true}' > package.json
  bun add --exact --ignore-scripts @habitat-ai/cli@0.16.1 @habitat-ai/sdk@0.16.1
  node "$proof"
  bun add --exact --ignore-scripts evlog@2.41.0
  node "$proof" --compare-evlog
)
```

Run `bunx nx run runtime-harnesses:acceptance:async-native-telemetry` in the
installed workspace for the independent scheduler check. It uses the pinned
Inngest Dev Server and synthetic local calls.

A local finish records the application's decision to observe. An exporter
callback reports the provider’s view. A flush asks the provider to send
pending data. The release deadline bounds how long shutdown waits.
The stalled receiver read four command spans and withheld its reply.
The provider counted zero successful callbacks. Storage requires a separate
backend read. [HAB-120](https://linear.app/mateic/issue/HAB-120)
covers that boundary.
