# Where a plugin gets its caller

An API request, a tool call, a local reconciliation and a retried workflow can
reach the same service. Each has to establish its own right to act. This guide
traces plugin kinds in the [public SDK](../../packages/core/sdk/README.md).
[Architecture](HABITAT_ARCHITECTURE.md) defines the kinds and
[runtime realization](HABITAT_RUNTIME_REALIZATION.md) defines their execution.

**At startup**, the app declares membership. A process selects occurrences
and a profile selects providers. Habitat derives the required dependencies,
acquires resources, binds the declared clients and mounts the selected
surfaces. Selection limits what runs. It proves nothing about the next caller.

**During a call**, the app establishes the caller at a trusted boundary. In
the diagrams below, **bind** means calling the declared client's
`withInvocation(...)` inside the active operation with the fields that
service expects. Habitat checks their shape. The service decides whether
that caller may act on that record. An ID copied from input can pass a
schema check and still be a lie.

**At shutdown**, Habitat stops admission and waits for native work and
finalizers before releasing their dependencies. A lifecycle check answers
“can this operation still run?” It cannot identify a caller.

## Server

### Public API

> HTTP → optional source check → matched oRPC procedure → verify caller → **bind** → service → HTTP response

Use `admitHttp` on the Elysia harness when all ordinary HTTP traffic must
pass the same source check. Only `true` allows dispatch. A refusal
Response ends the request. This check supplies no invocation identity.
Use native oRPC middleware on the protected procedures or verify the Web
`Request` inside the operation. The Elysia harness may try several routers.
The generated OpenAPI document has its own route and skips procedure
middleware. The listener check covers it too. Select `publicDocument: false`
to omit it.
oRPC maps the result or declared error to HTTP.

See the [API fixture](../../packages/core/sdk/test/fixtures/server-runtime.ts)
and the [matched middleware example](HABITAT_RUNTIME_REALIZATION.md#125-server-api-plugin).

### Public WebSocket calls

> Browser upgrade → check Host and Origin → verify session → native open → optional connection resource
>
> Each frame requesting a procedure → native oRPC invocation → **bind** → service → one reply

The Elysia harness checks the literal upgrade path and handshake. A failed
upgrade never falls through to `admitHttp`. The
public plugin's `webSocket.admit` checks credentials. The app chooses the
procedures in `webSocket.router`. A denied handshake and a capacity refusal
skip handler middleware. HTTP middleware only guards HTTP routes.

Use `webSocket.open` when a resource must live between calls. Its scoped
Effect receives the verified caller, declared capabilities, a connection
signal and `withdraw`. Only setup receives an optional verified `handoff`
string from admission. Calls share the immutable caller and the result in
`context.connection`. Each call gets its own signal and clients. The service
rechecks grants on each operation.

Call `withdraw({ code, reason })` to stop just that peer, even while idle.
When permission can expire before a timer fires, supply a synchronous
`canSend(connection)`. Only `true` on the same live connection allows
the host to enqueue the encoded reply.
The host interrupts pending calls and suppresses replies still being
encoded. It cannot recall a reply already in the native queue. If a write
loses its reply, verify the new connection and look up the receipt before
retrying. See the [socket fixture](../../packages/core/sdk/test/fixtures/server-websocket.ts)
and [browser setup](../product/sdk/websockets.md#call-a-service-over-a-browser-websocket).

### Internal RPC

> First-party request → verify peer → RPC handler → **bind** → service → RPC reply

An internal route needs a trusted ingress or a verified peer. A `/rpc`
prefix grants no access. The [RPC handler](../../packages/core/sdk/test/fixtures/server-runtime.ts)
can instead [dispatch a workflow](../../packages/core/sdk/test/fixtures/workflow-admission.ts).
A successful send returns event IDs. The receiver makes a fresh decision
when it runs. Delivery and workflow completion can still fail.

### MCP catalogue

> HTTP gate or trusted launcher → native MCP handler → **bind** → service → tool result

For HTTP, every eligible request passes through `admit(request, signal)`,
including discovery and session operations. With `http`, Habitat checks
the path, Host and Origin. With an [attached handler](../product/sdk/mcp.md#attach-mcp-to-an-existing-http-host),
the existing host checks authority and limits before forwarding the request.
The handler checks the path and allowed origins. The app can bind evidence
the host has already verified for this request.

In the [transport fixture](../../packages/core/sdk/test/fixtures/mcp-runtime.ts)
the app binds `mcpHttpCaller(Caller)` once. Its verifier returns a response
or `Caller.context({ actor })` for this request. Native visibility and the
tool share that value. The handler passes the actor to `withInvocation`.
Plain `true` admits a request without identity. The caller middleware refuses
a missing binding. It cannot fall back to a process default.

An attached response can carry progress while a service is still running.
Keep the host's slot until the reader finishes or the first cancellation
settles. Stopping the mount detaches its route and joins admitted work
before registration and provider cleanup. Other routes stay available.

For stdio the launcher supplies local trust. Choose a restricted catalogue
when the child should have fewer capabilities.

An initialization request never runs tool middleware. Listing can evaluate
visibility for several registrations without running any tool. Enforce
access on a direct call too. A session ID, a tool argument and a tunnel
cannot prove who called. Habitat's global middleware tracks the handler
lifetime and supplies no identity. Effect owns protocol errors and tool results. See
[protect an HTTP endpoint](#protect-an-http-endpoint).

### Local server trigger

> Subscription ready or app wake → fresh pass with app-selected caller → **bind** → service → settlement

Habitat starts the subscription after all selected hosts have mounted. The
driver waits for each pass to settle before taking another wake. The app
chooses the caller for each pass and owns any mapping from operator signals
to wakes. This path skips HTTP and MCP middleware. Domain authorization still
runs when the pass calls the service. A typed failure leaves the driver
waiting for the next wake. The app decides when to retry and what to buffer.

The [local runtime fixture](../../packages/core/sdk/test/fixtures/local-runtime.ts)
runs with just the local harness or with an API. When cohosted, the pass and
an interactive request contend on the same writer lock. Use async when work
must survive a process restart. See the
[local runtime contract](HABITAT_RUNTIME_REALIZATION.md#1262-local-server-trigger).

## Async

Inngest owns delivery, history and retry. With [signature verification](https://www.inngest.com/docs/platform/signing-keys)
enabled, a valid delivery signature authenticates Inngest. The original
user still needs a separate check. The local fixture sets `isDev: true`
and skips signature verification. Habitat decodes
declared input and gives the step callback access to the selected clients.
The outer `run` has no clients or resources. A step that acts for a user
needs a fresh decision about that user's authority.

### Workflow

> Named event → native run → live step → **bind** → service → recorded result or retry

In the [replay fixture](../../packages/core/sdk/test/fixtures/async-runtime.ts)
a retry re-enters the outer function. A completed step returns its saved
result and skips the callback, including binding and checks inside it.
Verify mutable permissions in the step that performs the write. Make that
write safe to retry. For a permanent denial, the step can return a safe,
serializable result such as `{ outcome: "denied" }` and the outer function
can stop on that result. The fixture deliberately fails a step to retry it.

### Consumer

> Matching event → decode payload → consumer step → **bind** → service → completion or retry

[Habitat decodes input](../../packages/core/runtime/process-runtime/src/async-function-bundle.ts)
before the authored run. An event can reach several functions. Each consumer
owns its interpretation and checks. The [fixture](../../packages/core/sdk/test/fixtures/async-runtime.ts)
delivers a valid event to a consumer and tests invalid input on a workflow.

### Schedule

> Cron trigger → establish job authority → live step → **bind** → service → result or retry

A schedule has no implicit human caller. The job can use a service identity
or resolve the relevant account in a step. The
[schedule fixture](../../packages/core/sdk/test/fixtures/async-runtime.ts)
checks native registration. It does not wait for the clock to fire.

## Local commands and hosts

### CLI topic

> Oclif parse → operator policy → command Effect → **bind** → service → output or exit

The application chooses which local identity or credentials to accept.
[The generated command](../../apps/habitat/generators/example/files/plugins/cli/topics/greeting/src/commands/hello.ts.template)
binds inside its Effect. Oclif owns presentation and exit. [Help and parse
errors](../../apps/habitat/test/support/oclif-runtime-matrix.ts) can finish
without entering the command. This path is distinct from installing external
CLI extensions or distributing [Marketplace content](../../AGENTS_SPLIT.md).

### Agent tool

> Host call → check caller and decode arguments → tool Effect → **bind** → service → value or stream

The host establishes caller trust. Habitat decodes input before executing
the tool. A model can supply arguments but cannot grant authority. A failure
returns to the host. [The adapter tests](../../packages/core/sdk/test/runtime-adapters.test.ts)
exercise the callback, including invalid input and failures.

### Mac menu bar

> Finder launch → select the existing web process → attach the menu → verify the local page → enable Open

The [installed Mac entry](../product/sdk/mac-menu.md) adds one fixed action.
Open checks the current owner and page again before handing the address to
the browser. It supplies no identity, service client or callback. The web
listener still admits requests and the service still authorizes operations.
A second instance can open the same page. Quitting it leaves the owner
running. Quitting the owner withdraws the address before draining requests.
The [Mac acceptance test](../../packages/core/sdk/test/fixtures/mac-menu-runtime.ts)
runs the moved app with a hidden menu and records what it would open.

### Desktop background task

> Local trigger → host policy → background Effect → **bind** → service → value or failure

The host chooses when the callback runs and on whose behalf. Cadence is
metadata. A local retry ends with the process. Use a workflow if the job
must survive a restart. [The adapter tests](../../packages/core/sdk/test/runtime-adapters.test.ts)
exercise the callback. Neither this test nor the agent test starts a
production desktop or agent host.

## Web

### Web app

> Bun request → static bundle **or** request Effect with declared resources → Web response

An HTML asset can bypass the request Effect entirely. Put shared access
controls ahead of both routes when required. The
[request handler](../../packages/core/sdk/test/fixtures/web-native/entry.ts)
receives a Web `Request` and declared resources. It has no direct service
client. A browser request to an API starts a new trust decision there.

## Protect an HTTP endpoint

For an OAuth-protected MCP resource at `https://example.org/mcp`, keep the
public URL in deployment configuration. Serve public
[protected resource metadata](https://www.rfc-editor.org/rfc/rfc9728.html#section-3.1)
at `https://example.org/.well-known/oauth-protected-resource/mcp` on
the trusted ingress. The MCP listener serves only its configured path.
Set `resource` to the exact public resource URL and list the trusted
`authorization_servers`. The issuer owns login and issues tokens.

The application's HTTP policy checks the credential, issuer, expiry and
intended resource. For a missing or invalid token, return HTTP 401 with
the [MCP challenge](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
pointing to that metadata.

```http
WWW-Authenticate: Bearer resource_metadata="https://example.org/.well-known/oauth-protected-resource/mcp"
```

If HTTP admission requires a scope the valid token lacks, return HTTP 403
and name the minimum scope in the challenge.

```http
WWW-Authenticate: Bearer error="insufficient_scope", scope="calendar:read", resource_metadata="https://example.org/.well-known/oauth-protected-resource/mcp"
```

If the service later denies an operation, map that denial to a safe tool
failure and check `isError` in the client. Keep credentials out of invocation
data and error messages. Test listing and direct calls. When sessions are
enabled, change credentials on the same session and check every enabled
session operation. For a concrete local example
see the [single-user launcher](../product/sdk/mcp.md#launch-over-guarded-streamable-http).
