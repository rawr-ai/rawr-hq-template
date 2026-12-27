## Context

The harness alone holds Bun's server and original request. The adapter binds
each invocation. The execution runtime projects a fresh, scoped resource view.
An invocation can outlive the handler while a response body drains.

## Goals / Non-Goals

Let an admitted handler ask for bounded inactivity before quiet work. Keep
resource lifetime, listener ownership, authorization, retries and application
deadlines unchanged. Leave HTML routes and shared HTTP/2 timeouts alone.

## Decisions

Use one synchronous boolean operation. A handler can immediately choose a
cached response or a refusal without a separate capability query. The stock
host pins HTTP/1.1 and binds the original request. A custom host may pass a
request-bound function or omit it. Keep a separate one-argument overload
because Bun passes its own server as the second argument of a direct route.

Validate and revoke per invocation. Preserve the existing scoped resources
when projecting the operation. Closing the setter prevents later changes
without resetting the timeout already applied to a streaming response.

## Risks / Trade-offs

Fabricated contexts need a false-returning function. A custom host must know
its transport can isolate an allowance. Request headers cannot establish this.
Bun checks idle connections periodically, so qualify broad timing windows
on real sockets separately from deterministic request and cancellation tests.
