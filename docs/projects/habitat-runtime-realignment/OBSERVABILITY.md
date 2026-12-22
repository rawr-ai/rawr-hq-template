# Observability and semantic events in Habitat

**HAB-50 · Informative discovery record · 11 December 2026 · Design direction accepted**

[HAB-50](https://linear.app/mateic/issue/HAB-50) asks what a consumer may
conclude when an operation finishes, an observation disappears or a reply is
lost. The Habitat Director accepted the architecture and qualification
sequence on 11 December 2026. [D-5](deferred-capabilities.md#d-5-full-observability)
remains open and owns re-entry. Source owners still decide meaning and
service owners still decide access and action.

**Decision** — Write down the last result owed to each consumer before
choosing a transport. Keep one process-owned OpenTelemetry pipeline for
diagnosis. Let the native operation owner decide its outcome and the product
commit any fact that must survive loss of telemetry. Stop at durable admission
only when the source has promised admission. If two recipients are each owed
a result, preserve two independently recoverable outcomes. A read can inform
a decision. Only the serving authority can permit an effect.

A trace can connect the two paths. The service owns the business result.

```mermaid
flowchart LR
    N[Native attempt] --> T[Technical observation]
    T --> P[Process provider]
    P --> Q[Collector and query]
    N --> S[Service commit]
    S --> H[Recoverable handoff]
    H --> R[Recipient read]
    R --> A{Authorized now?}
    A -->|Yes| E[Effect receipt]
    A -->|No| F[Refusal]
    S -. optional correlation .-> T
    classDef diagnostic fill:#e0f2fe,stroke:#0369a1,color:#0c4a6e
    classDef product fill:#dcfce7,stroke:#15803d,color:#14532d
    classDef decision fill:#fef3c7,stroke:#b45309,color:#78350f
    class T,P,Q diagnostic
    class S,H,R,E product
    class A,F decision
```

The diagram shows a write with a promised response. Each arrow is a point
to verify. A read-only lookup can omit the lower path. A local transaction
can settle a write without a handoff. A disabled provider can omit the upper
path. The collector and store are proposed qualification targets.

## Frozen comparison envelope

Hold the same source change, failure schedule, promised result and observable
counterexample fixed when replacing a mechanism. The five product designs
below are tests of the architecture. They do not announce shipped products.

| Product decision | Who owns what | Minimum result | A result that defeats it |
| --- | --- | --- | --- |
| Can a caller safely retry a failed command or request? | The native host owns each invocation and attempt. The service owns any committed change. | Distinguish success, declared failure, defect, interruption and missing evidence. Preserve the original result. | Two terminal outcomes for one attempt, or a disconnected caller is told that no write occurred. |
| Should an operator investigate a pressure episode or stand down? | The host source owns episode identity and recovery. The responder owns intervention. | Associate opening and recovery with the same episode. A stale opening cannot revive a recovered episode. | Loss of a sample closes an episode or replay starts another response. |
| Can a release desk stop retrying a publication notice? | A catalog owns a published revision. Its indexer and an independent subscriber own their own results. | Preserve the publication across lost replies and show each owed result separately. | A completed index masks an offline subscriber or replay applies the update twice. |
| Can a workflow request agent help after a failed step? | The workflow owner classifies attempts. The receiving service checks current authority to start work. | Distinguish retries and canceled runs from a fresh request. Recheck permission before acting. | A late step or a replay after revocation starts new work. |
| Can support reconstruct what was known at a past cut? | The source owns revision history. The store owner governs retained observations and access. | Return the authorized evidence visible at that cut, with gaps and later arrivals identified. | A later receipt silently rewrites the earlier answer or expired evidence is reported as proof of absence. |

These decisions assume a diagnostic gap is tolerable and a lost product
commit is consequential. A product that promises complete audit history
changes that assumption. It needs an authoritative retained record even if
it never sends a notification. Conversely, a dashboard that can refresh from
current state can omit delivery entirely.

## What 0.9.4 establishes

The peeled [habitat-cli-v0.9.4 source](https://github.com/rawr-ai/rawr-hq-template/tree/30d2ccc18e590e81d56af61ff557f3397b020bb6)
and main matched at review. Relative source links below refer to that baseline.
The [design philosophy](../../system/HABITAT_DESIGN_PHILOSOPHY.md#native-semantics-meaningful-habitat-boundaries),
[architecture](../../system/HABITAT_ARCHITECTURE.md#runtime-observation) and
[runtime realization](../../system/HABITAT_RUNTIME_REALIZATION.md) assign
lifetime to the selected process and semantics to the native owner.
[Observation](../../../openspec/specs/app-runtime-realization/spec.md#requirement-observation-records-without-controlling-realization)
projects bounded evidence. It cannot start work or select resources.

### Capability and authority matrix

| Producer and contract | Consumer can rely on | Where that evidence ends |
| --- | --- | --- |
| [App and telemetry provider](../../../packages/core/sdk/test/telemetry-provisioning.test.ts) | A profile selects the provider. The process shares one acquisition across cohosted roles and owns release. | A cold declaration makes no network call. An app selection grants no product data rights. |
| [Telemetry resource](../../../resources/telemetry/contract.ts) and [exporters](../../../resources/telemetry/providers/opentelemetry-node/exporters.ts) | An Effect can emit a bounded technical log, inspect availability, diagnostics and per-signal callback counts, or flush to a monotonic deadline. | A callback counts items presented, including repeated cumulative points. Queue loss and partial rejection escape that count. Even `flushed` permits missing rows. |
| [Node provider](../../../resources/telemetry/providers/opentelemetry-node/enabled.ts) and [record filter](../../../resources/telemetry/providers/opentelemetry-node/records.ts) | At the 0.9.4 baseline the provider selects flat attributes and attaches active context. The author minimizes message content. | Filtering keys and [redacting configuration headers](../../../resources/telemetry/providers/opentelemetry-node/runtime.ts) leave native exception text, stack and span status to qualify. |
| [Oclif command](../../../openspec/specs/runtime-harness-boundary/spec.md#requirement-oclif-telemetry-is-app-selected-and-process-scoped) | The caller retains command output and exit classification. The [installed CLI assertion](../../../apps/habitat/test/support/agent-plugin-telemetry-matrix.ts) follows one command trace through execution, procedure and service, then `oclif.finally` and `oclif.flush`. | A parse refusal can precede acquisition. The command span cannot attest that every service change committed. |
| [oRPC procedure and Effect exit](../../../packages/core/runtime/process-runtime/src/server-request.ts) | The [reader](../../../packages/core/runtime/observation/src/server-procedure.ts) checks launch, surface, path and returned/rejected outcome. It admits optional error code, trace ID and separate typed failure, defect and interruption flags. | Process correlation repeats. A path can run concurrently. A procedure return can precede stream drain. Missing flags say nothing about an Effect exit. |
| [SDK service middleware](../../../packages/core/sdk/src/service/middleware/observability/index.ts) | The service can enrich a span and observe duration through [advisory callbacks](../../../packages/core/sdk/src/service/middleware/observability/types.ts). | A callback has no commit authority. Rejected promises can still end a 0.9.4 process. The procedure publisher has its own rejection containment. |
| [Workflow dispatcher](../../../packages/core/sdk/test/fixtures/workflow-admission.ts) and [native Inngest](../../../packages/core/sdk/test/fixtures/async-runtime.ts) | The producer receives event IDs. Native history can show separate receiver runs, failed steps and attempts. | A send result cannot attest execution. Run cancellation can coexist with completion of an already active step. |
| [Bus admission and recipient read](https://linear.app/mateic/issue/HAB-25#comment-76a800ec-e2b9-467d-80f2-028e890f9fa6) | The local 0.9.3 witness below establishes a specific stored message and read. | A read grants no permission to act. [Rex startup](https://linear.app/mateic/issue/BUS-10) needs a separately authorized target and result. |
| [Collector and store](../habitat-sdk-recovery/backend-reuse.md#september-15-readiness-receipt) | The operator demonstrated setup and teardown. | No retained Habitat observation, complete time range or audit history follows from readiness. |

### Receipt ledger

* **Release and native controls.** The [0.9.4 CI job](https://github.com/rawr-ai/rawr-hq-template/actions/runs/48683815127/job/149641253844)
  accompanies the [Director’s evidence](https://linear.app/mateic/issue/HAB-50#comment-15663736-5f12-4cc2-bbc0-59594386ca0d).
  One event produced two distinct receiver runs. A retried step ran twice
  while adjacent completed steps ran once. A canceled run stayed canceled
  after its active step finished. The installed SDK probe separated declared
  failure, defect and interruption even where HTTP status could not. The
  [server fixture](../../../packages/core/sdk/test/fixtures/server-runtime.ts)
  checks abort finalization, trace ancestry and a sanitized HTTP response.
  [Earlier CLI qualification](IMPLEMENTATION.md#native-cli-input-admission)
  covers input refusal, signals and rollback. None proves a unique semantic
  terminal record or safe exception bytes on the export wire.
* **Independent negative controls.** The same review passed a valid batch
  and rejected empty logs with the historical predicate at
  `ef253df19e2fc10df2915307e4143a957056f361` (`src/model.ts`, lines 187–211).
  It also accepted a duplicate matched request displacing an unmatched one
  and a flipped operation outcome. Schema validity and counts missed both.
  A separate schema probe admitted a flushed result with one callback and
  no backend receipt.
* **Service failure isolation.** In the [Director’s installed matrix](https://linear.app/mateic/issue/HAB-50#comment-cfe4f970-fa0f-48de-9267-5c98286236ab),
  Node 22.22.0 and Bun 1.4.5 each exercised return and throw with healthy,
  throwing and rejecting observers. All 12 preserved original value or error
  identity. Eight healthy or synchronous controls exited 0. Four rejected
  observers exited 1. [HAB-51](https://linear.app/mateic/issue/HAB-51)
  owns that separate service issue. D-5 cannot assume it fixed.
* **Local handoff.** The Director accepted [HAB-25](https://linear.app/mateic/issue/HAB-25#comment-76a800ec-e2b9-467d-80f2-028e890f9fa6)
  on the narrow local boundary. Signed synthetic Linear and GitHub inputs
  crossed SDK **0.9.3** Connect and real Bus publish logic on a disposable
  ledger. An injected lost reply and separate redelivery yielded one stored
  message and one recipient read per source. Five negative cases had no Bus
  effect. This leaves hosted redelivery, offline recovery, authorization
  and downstream effects unproved.
* **Historical infrastructure.** [Source retirement](../habitat-sdk-recovery/telemetry-retirement.md)
  closed 35 obsolete PRs and retained historical material. The
  [September receipt](../habitat-sdk-recovery/resources/research/backend-readiness-2026-09-15.json)
  records four tables, three empty HTTP probes and cleanup. No workload
  events were sent. Reuse the recipe only.

## From authoring to the consumer

### A process and a procedure

This [public SDK](../../../packages/core/sdk/package.json) example declares a
requirement and a selection. The app places `need` in its process or plugin
`resourceRequirements` and uses `profile` on the entrypoint. The test source
supplies the `telemetry` config. The declaration alone acquires nothing.

```ts
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles"
import { requireResource } from "@habitat-ai/sdk/runtime/resources"
import {
  defineOpenTelemetryNodeRuntimeProvider,
  TelemetryRuntimeResource,
  type TelemetryResource,
} from "@habitat-ai/sdk/telemetry"

const need = requireResource({
  resource: TelemetryRuntimeResource,
  reason: "Diagnose catalog requests",
})
const provider = defineOpenTelemetryNodeRuntimeProvider({
  releaseDeadline: () => ({ deadlineMonotonicMilliseconds: performance.now() + 2000 }),
})
const profile = defineRuntimeProfile({
  id: "catalog-test",
  configSources: [{ kind: "test" }],
  providers: [providerSelection({
    resource: TelemetryRuntimeResource,
    provider,
    config: { kind: "runtime.config", key: "telemetry" },
  })],
})

function observeLookup(t: TelemetryResource, hit: boolean) {
  return t.emitTechnicalLog({
    severity: "info",
    eventName: "catalog.lookup",
    message: "Catalog lookup finished",
    attributes: { "catalog.hit": hit },
  })
}
```

Derivation and compilation resolve demand. Provisioning acquires the selected
provider once. A bound consumer obtains the value with `resources.get(need)`
and yields the returned Effect in its existing execution. Include
`catalog.hit` in `exportedAttributePaths` to export that boolean. From
0.16.0, include `catalog.lookup` in `exportedNames` to retain the event name.
The Node provider omits the message body. See the
[SDK export policy](../../../packages/core/sdk/README.md#choose-what-the-node-provider-can-export)
for literal string values and names. Disabled
telemetry can drop this observation without changing the lookup. On stop the
runtime releases the provider under the sampled deadline. See the
[public surface](../../../packages/core/sdk/src/telemetry.ts) and
[provider controls](../../../resources/telemetry/providers/opentelemetry-node/test/provider.test.ts).

For a write, the service decides whether a revision exists. oRPC reports the
procedure result. Effect reports its exit where applicable. A client abort
can leave the caller uncertain after a commit. A retry decision then needs
the service’s operation key and status lookup. Neither an HTTP code nor a
missing span resolves it. Oclif similarly preserves the native command
outcome if cleanup fails.

### A publication and a workflow

Suppose a catalog commits revision 42 and owes an index update. A source
key such as `catalog/item-7/revision-42/published` identifies the transition.
Store the fact time, schema version and approved payload with that revision.
A recoverable change feed may already suffice. If a crash between commit and
send would lose the obligation, commit an outbox entry in the same transaction
and retry from it. An in-memory observer after commit leaves that gap open.

The [workflow admission fixture](../../../packages/core/sdk/test/fixtures/workflow-admission.ts)
has a server-only producer. In this adapted excerpt, `target` is the selected async
plugin, `first` its exact workflow declaration and `east` a named client
requirement. These are application bindings. The handler receives the
projected dispatcher through the server plugin’s `workflows` selection.

```ts
import { useWorkflowDispatcher } from "@habitat-ai/sdk/plugins/server"

const workflows = {
  east: useWorkflowDispatcher(target, { workflows: [first], client: east }),
}

// Inside the bound handler, reuse the stored identity and payload on retry.
return context.workflows.east.send(first, value, { id: sourceId })
```

Keep the returned `eventIds` with the send attempt. Native Inngest owns
routing, runs, replay and step retries. A recipient records its effect against
the source key and its own identity. An acknowledgment lost after a commit
leaves the sender uncertain. Reconcile against the recipient or use an
idempotent destination before resending. If a remote effect has neither
property, report unknown and require reconciliation. A local receipt written
after a remote call cannot close that crash window.

For the hypothetical release desk, keep ordering per item revision where
the index requires it. Reject a stale revision or fetch current state on a
gap. Scope deduplication to source, fact, recipient and intended action. Bind
the key to immutable intent and refuse changed content on reuse. Bound retries
by an owner-set budget. Retain pending state and deduplication evidence through
the replay window. After expiry, reconcile before replay. No global ordering
or unqualified exactly-once effect follows.

### An episode, a responder and a later inquiry

A host can keep a local episode record and let an operator inspect it. If a
responder must learn about it while offline, retain the transition until the
agreed handoff. Link opening and recovery by episode and revision. Check
current state before escalation. The same check prevents a delayed workflow
step from resurrecting a canceled request. The receiving service verifies
principal, target, action and current policy before asking Rex to start work.
Record refusal, authorized request, observed start and completed effect
separately. A wake alone settles none of them. [Host production](https://linear.app/mateic/issue/HAB-49)
and [response policy](https://linear.app/mateic/issue/BUS-32) remain independent.
The Director’s ordinary-load HAB-49 sample began and ended at normal pressure
with no callbacks. It measured normal startup cost only. Pressure transitions,
recovery and delivery remain unproved by that sample.

For support, suppose the source recorded recovery at 10:02 and the store
received it at 10:06. At the 10:04 store cut, report only what was visible
then. A later reconstruction by source time may include recovery. Preserve
both times and the store’s committed position or snapshot for that answer.
Join authorized records by source key and attempt, then use optional trace
and span IDs to find diagnostics. Across stores report each cut and gaps
unless a common snapshot is proved. Apply access checks at query time.
The data owner sets retention and deletion terms separately for facts,
receipts and diagnostic copies. Without retained history, report unknown.

## Remove one capability at a time

Compare each substitute against the same row of the frozen envelope. Price
the extra state and lifecycle only when removing it breaks that decision.

| Candidate or removal | What still works | Cost, loss and decision |
| --- | --- | --- |
| Keep native spans and bounded OpenTelemetry Logs alone | Command and request diagnosis, optional service detail | Existing provider, queues and shutdown. Sampling or loss can hide an attempt. Keep for diagnosis. |
| Add EVLog at the same native boundary | A candidate for collecting service fields into one final log | Adds per-attempt state, context propagation and race handling. Compare with a small native finalizer using the same Logs path. Defer unless it improves authoring or correctness under identical tests. |
| Remove collector and storage | Local diagnosis and source-backed action still work | Lose independent post-process queries. Reuse the pinned recipe only for that proof. Operating storage adds access, retention, capacity and cleanup obligations. |
| Read current source state or call a local handler directly | One online operator can inspect an episode or refresh an index | Least machinery. A crash or missed intermediate revision defeats a promised transition history. Use this when refresh suffices. |
| Retain a source fact, add an outbox only for a commit gap | Recover a publication after process loss | Transactional storage, draining, backoff and reconciliation belong to the source. Omit the outbox if existing durable history can resume exactly the owed work. |
| Use native Inngest instead of a custom retry loop | Workflow history, step replay and independent runs | Requires a selected client, worker and retained run evidence. Keep native mechanics. Verify separately any effect outside the run. |
| Admit to Bus, optionally route to Rex | Attributable mail can reach an agent. Authorized startup is a separate operation. | Retain operation mapping, read evidence and any required action receipts. Skip agent delivery for an ordinary workflow. Skip Rex when a read is sufficient. |
| Collapse all paths into one broker, schema or historical store | A single search surface could simplify correlation | A common envelope still cannot decide a commit, permission or effective cut. It adds migration, privacy and lifecycle costs. Reconsider only when independent consumers demonstrate a shared unmet contract. |

The [independent challenge](https://linear.app/mateic/issue/HAB-50#comment-cfe4f970-fa0f-48de-9267-5c98286236ab)
changes the recommendation in both directions. A single admission receipt
is too weak for two owed effects. Requiring two effect receipts for an
admission-only sender imposes a stronger and more expensive promise. Ask
which owner takes the remaining obligation at the handoff. If no owner can
recover it, the design fails there.

## Accepted qualification sequence

The Director accepted the order and scope of these proofs. None has run
as part of this packet. The first two settle independent questions and can
use the same synthetic request. The third depends on an explicit product
promise. The provider fixture and backend work remain uncommissioned.

### 1. Establish one terminal outcome per native attempt

**Open · native server owner with the telemetry resource owner.** Start
with one non-streaming oRPC Effect procedure. Seal the procedure result at
return or rejection and retain the underlying Effect exit separately. A
returned stream can still fail during consumption. Leave its drain outcome
unknown unless the host separately observes completion or interruption.
Give each invocation a unique key independent
of tracing, plus a new attempt ID on each retry. Use one invocation across
retries only where the caller carries that identity. Keep a distinct
immutable event ID for each final record. Capture source time on settlement,
receipt time at each sink and optional trace ancestry for diagnosis.

Run success, declared failure, defect and confirmed interruption separately.
Race two calls on the same path. Let an allowed service field arrive before
settlement, send another afterward and call finish twice with conflicting
results. Only the first observed native terminal result seals the record.
Check the early field survives and the late field is absent, including on
readback. Require one emission attempt with a healthy sink. Preserve
all native cause flags. A cancellation request alone leaves completion
unknown. Loss before settlement leaves a gap, never synthetic success.

Capture native exit before observation. Preassign the expected keys in an
independent invocation manifest. Record the local finish count and payload
at the owner before the sink can coalesce duplicate submissions.
With a healthy sink, compare the full **multiset** of invocation, attempt,
event and outcome against captured records before totals. Reject duplicates, substitutions,
missing attempts, outcome flips and cross-call enrichment. Compare original
return or error identity, cleanup, deadline and natural exit with observation
disabled, throwing, rejecting and pending. A pending observer cannot hold
the caller open. Count local finalization separately from exported rows.

Compare direct bounded logging with an EVLog candidate on the same inputs,
redaction policy, sink and shutdown budget. Any second exporter or lifecycle
owner disqualifies the candidate. If the native implementation suffices,
stop there. Repeat the winning rule against Oclif settlement and Inngest
run, step and attempt identities before generalizing. A run cancellation
and the later step result belong to different keys.

### 2. Qualify export safety, then read the stored records

The [installed provider fixture](../../../apps/habitat/test/fixtures/telemetry-privacy.mjs)
for [HAB-119](https://linear.app/mateic/issue/HAB-119) checks the wire and
diagnostics. It runs against the installed CLI and its matching SDK with
generated data only. To reproduce the unsafe positive control, run that
same fixture with `--raw-reference` from a consumer containing the published
0.15.0 pair. The normal installed-package check runs the protected path.
[HAB-120](https://linear.app/mateic/issue/HAB-120) owns separate proof of
collector processing and stored records. Keep external destinations closed.

First send a synthetic native exception to a captive local
receiver. The provider owns sanitization before bytes leave the process.
Plant distinct synthetic canaries in exception events, status text, stack,
attributes and log bodies. Pass an unsanitized local control through the
same receiver, decoder and scanner. Require detection in every intended
carrier before judging sanitized output. Check diagnostics with the same
positive-control discipline. Fail on leakage or loss of safe category, trace
ID or parent chain. Preserve the native error for the caller. Keep external
export closed while this is unproved.

With operator approval, follow the [digest-pinned Podman recipe](../habitat-sdk-recovery/backend-reuse.md#safe-local-setup)
on a pre-provisioned machine. Require cached image, owned identity, dynamic
loopback OTLP only, bounded requests and verified cleanup on every exit.
If a prerequisite is missing, report the proof blocked. Set a fresh
`receipt.id` resource attribute by including its key in both
`defaultAttributes` and `exportedAttributePaths` for an isolated process.
Verify the marker is absent before intake. Hold the same expected identities
and outcomes through three observations.

1. Decode what left the provider. Include a known log and correlated span.
2. Capture collector acceptance, processing and export evidence for the
   isolated batch, including rejection counts. If the collector exposes
   only readiness, leave processing unproved.
3. Use [parameterized in-container queries](../habitat-sdk-recovery/backend-reuse.md#readiness-is-not-delivery)
   against `otel_logs` and `otel_traces` by marker. Require nonempty matching
   rows, exact operation outcomes and trace ancestry, and no canary.
   Query sum and histogram tables for any claimed metric points with their
   own temporality and dimensions. A different marker must find nothing.

Inject a successful HTTP response with nonzero OTLP partial rejection on a
controlled receiver. The verdict must reject full delivery even when callback
counts look healthy. If only a count is available, keep individual identities
unresolved. Distinguish that protocol probe from actual collector rejection.
With telemetry disabled require zero sends. With an unreachable receiver,
require a failed or incomplete delivery verdict. Stall shutdown beyond the
deadline, release twice and try to emit a distinct marker after close.
Require a bounded return, one teardown and no new marker. Check the native
result in every case and record lost rows. A query proves visibility
at that cut only. Restart durability, HyperDX UI readback and retention
claims each need their own observation.

### 3. Qualify the last promised handoff only

**Conditional · source service owner with the named recipient owners.**
Reuse the local HAB-25 result for its exact scope. For a stronger release
desk promise, disable telemetry, commit once, lose the admission reply,
restart the sender and replay the same ID and intent. Let A commit while B
is offline. Verify B is pending. Run two otherwise identical cases with
separate fact IDs and a fixed recovery deadline.

| When B returns | Evidence required from the recipient owners |
| --- | --- |
| B is still authorized | B catches up within budget. A and B each commit one effect. Replay again and require no further change. |
| B lost authorization before resuming | B records refusal and commits no effect. A still has just one effect. Replay cannot bypass refusal. |

Inspect storage, read, authorization decision and actual effect state
independently for each recipient. A changed intent under the same key must
fail. A missing receipt leaves the sender uncertain until reconciliation.
Reject aggregate success while B is unresolved or refused. Independent
review added the authorized recovery case because permanent non-delivery
could otherwise pass the revocation test.

If the selected native transport already supplies all required recovery and
per-recipient evidence, use it. Otherwise add the smallest missing record
at its owner. Do not make the telemetry provider responsible for replay.

## Director’s decision

The Habitat Director accepted one process-owned OpenTelemetry path,
source-owned durable facts and qualification through each recipient’s last
owed result. Where a recipient is owed an effect, test both authorized
recovery after an outage and refusal after revocation. An admission-only
promise ends at durable admission.

Keep EVLog as a comparison option. No shared event schema, broker, external
export or backend activation is approved. Commissioning a provider fixture
would require named owners and an authorized environment. Qualifying a
stronger delivery guarantee depends on a source owner specifying exactly
which result discharges the obligation.

[D-5 reactivation](deferred-capabilities.md#reactivation-record) still requires
the owners’ qualification receipts and accepted integration release. This
packet closes no D-5 obligation and changes no SDK, service or host contract.
