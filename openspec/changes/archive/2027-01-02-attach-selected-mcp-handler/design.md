## Context

The native HTTP listener and a host that already verifies its own requests
need the same selected tools. Both should use Effect's HTTP protocol and the
service clients supplied by the process. The difference is who owns the
socket and how the host obtains the verified caller.

Two independent observations shape the lifetime. In a loopback trial, a
client disconnect let a second request enter a single work slot while the
first service was finalizing. Passing the signal explicitly was insufficient.
In a second host, the same slot stayed occupied until both an upstream read
and cancellation of its body had settled. Shutting down the whole listener
would hide that difference.

## Goals / Non-Goals

- Let a host install one handler, supply a decision for each request and
  consume a normal Web response.
- Preserve caller isolation, selected services, progress, backpressure and
  bounded host work. Let a host retire the mount while other routes keep running.
- Keep authentication, domain authorization and external work at their
  existing owners. Leave hosting products, OAuth, tunnel configuration,
  automatic route collection and deployment unchanged.

## Decisions

### Select a transport at the entrypoint

A host that can register a route selects `http-handler` on `createMcpHarness`.
The attachment receives a path and a function. It installs the function and
returns the cleanup that removes that registration. The application checks
for route conflicts and removes only its own registration. Attachment must
either succeed or leave the prior routes intact.

The harness still runs the selected registrations once in `payload.serve`
and uses [Effect's HTTP layer](https://effect.website/docs/v4/api/effect/ai/McpServer).
An independent tool registry would duplicate selection and middleware.
Mounting a second HTTP listener would move verified requests across another
trust boundary. Exposing the internal caller conversion alone would leave
each host responsible for request tracking and stream cleanup.

We compared `layerHttp` and [`layerHttpRequestScoped`](https://effect.website/docs/v4/api/effect/ai/McpServer#layerhttprequestscoped).
The latter supports sessionless protocols. With either layer, canceling
before headers let a competing request take the only slot while the first
service was finalizing. Keep the same HTTP layer for both listener choices.
Use the service invocation group to decide when the slot is free.

### Keep the decision beside the request

The host runs its normal intake checks and supplies `admit` at dispatch.
It can use a verifier directly or close over its verified evidence and map
that evidence to a typed caller. A host with an independent deadline can
supply its signal too. A refusal transfers to the host when the handler
returns it. If stop wins between the verifier's decision and that handoff,
the harness cancels the unused body and awaits disposal. An admitted
request carries a fresh binding in the native request context.
The process admission middleware tracks work. It grants no identity. The
service still checks current permissions before reading protected state.

### End the exchange when its work ends

[Effect's Web handler](https://effect.website/docs/v4/api/effect/http/HttpEffect)
can return a response before all the work behind it has settled. Make the
router interruptible and bind an existing invocation group to the first
native handler in this request. Its service descendants remain in that
group when the waiting client is interrupted. A protocol request that
uses no handler needs no group. Sharing a group across requests would
make unrelated calls wait for one another.

Stream an available chunk when requested. Delaying all bytes until service
completion would lose progress. The host owns framing and backpressure and
must retain and await the first reader cancellation on a failed write.
A pending read and even a second cancellation may complete before the
underlying cancellation finishes. On disconnect or stop,
the harness can cancel the native body even when the host has a locked
reader. Recheck cancellation after native reads and after cleanup. An abort
can make the native stream end normally. Stop accepting new requests, join
accepted work and dispose registrations before the process releases
providers. The existing listener keeps its graceful drain for admitted
finite operations.

## Risks / Trade-offs

- An external operation can outlive the fiber that requested it. Its owner
  must propagate cancellation and join actual settlement inside the service.
  An untracked promise cannot be recovered by the harness.
- A client can receive a complete byte count before the server releases its
  slot. The host must use the observed completion of the exchange for capacity.
- A host can abandon a live body. It must read or cancel during normal
  operation. A separate stop test holds the outer reader without cooperating.

## Migration Plan

A host can keep its listener, caller service and selected catalogue. Replace
its hand-written transport and completion bookkeeping, then run the same
discovery, denial, disconnect and shutdown cases. If an adoption check fails,
keep the current host until the difference is understood. The original stdio
and listener choices remain available.
