## Context

An MCP catalogue lives for the process. Its callers change per HTTP request,
even when an MCP session survives. A single request can evaluate many visibility
checks or skip tool middleware entirely. Habitat already owns a single point
before dispatch. Effect already propagates the Web handler's request context.

## Goals / Non-Goals

Check the configured HTTP policy once, isolate callers, preserve native
visibility and invocation lifetimes, and keep ordinary consumers independent
of MCP. Keep authorization policy, identity providers, metadata publication,
tunnel credentials and grants outside the runtime. The application may
intentionally admit a public request with no caller.

## Decisions

### Bind one application key before dispatch

`mcpHttpCaller(Caller)` connects an entrypoint's `admit` adapter to native
Effect MCP middleware. The application's verifier returns a Web response or
`Caller.context(value)`. Validate an explicit, non-null binding before protocol
dispatch. Forward only that binding inside a private request context through
[Effect's Web handler](https://effect.website/docs/v4/api/effect/http/HttpEffect#towebhandler).
Use [raw lookup](https://effect.website/docs/v4/api/effect/Context#getorundefined)
so a service default cannot authorize a request. Plain positive admission
supplies an empty binding. A protected registration refuses an absent key.

Directly asking the current fiber for the application's key allowed a privileged
ambient value to satisfy an unrelated request in the control. Deferring the
first check to MCP middleware also misses initialization. Checking an arbitrary
Effect context without an expected key accepts an empty or unrelated context.
A key-bound adapter lets TypeScript reject those mistakes at the verifier.

A native visibility predicate combines with the provider middleware. Only
dependent registrations request the service. The application can provide
a request-local cached Effect when resolving a subject is expensive. Static
skills can skip that lookup after endpoint admission. A selected service
still decides whether the verified caller can perform the requested operation.
The global lifetime middleware tracks drain and supplies no identity.

### Keep the listener and cancellation native

Retain exact route, authority and Origin checks. Use Bun's listener size limit,
preserve application challenge responses and pass the original request plus
a signal combining client cancellation and process stop. An application must
pass that signal to its cancellable verifier. Recheck after verification.
Native graceful stop alone leaves a pending verifier's request signal open.
Already admitted operations keep their existing drain and finalization.

### Isolate the catalogue declaration

An explicit MCP author entry can import Effect's native symbols directly.
Keep their association with the registration in a private, import-neutral
lookup. Retain the exact selected graph and occurrence and keep executable
references out of plans. The ordinary API entry and a consumer supplying
its own host need no loader. Static references on the explicit path remove
an asynchronous boundary before registration.

The public definition is cold and direct. Authors use a normal function
when an option varies. Avoid two parallel ways to create the same catalogue.
Other plugin kinds retain their current public contracts.

## Risks / Trade-offs

- Moving an import and removing the builder method require a coordinated
  consumer update. Check public declarations and run a fresh installed pair.
- Effect keys are namespaced by the application. Code in one process is
  trusted. Isolation between simultaneous requests requires explicit binding.
- A tunnel can rewrite public metadata locations. Keep the public resource
  URL explicit. Local testing cannot attest live enrollment.
- A bundle with zero native MCP modules may still retain unrelated code.
  Compare attributed bytes and execution on both ordinary and explicit paths.
