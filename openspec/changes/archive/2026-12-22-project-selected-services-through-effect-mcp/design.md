## Context

An MCP server presents a deliberate set of application operations to a client.
A service owns the operation. A server plugin decides how to describe it, who
may invoke it and what the result means to that client. A harness transports
the exchange. Each choice has a different lifetime.

```text
resource contract + provider selection
             ↓
service implementation and its invocation-bound client
             ↓
server/mcp plugin → Effect registrations for the intended audience
             ↓
app membership → profile and process → one entrypoint → startApp
             ↓
      one selected catalogue
        ├─ stdio → local client
        └─ Streamable HTTP → protected endpoint ← optional tunnel client
```

The diagram shows ownership. At startup the entrypoint is selected first.
Until the process is compiled, its inputs remain cold. At request time the
client travels in the opposite direction, through admission and an explicit
tool handler to the selected service.

## Goals / Non-Goals

Authors should be able to use native Effect toolkits and the same service
clients as other plugins. The same catalogue must run on local pipes and
HTTP without copying a server, generating an OpenAPI detour or opening a
second provider graph. A protected endpoint can be a private connector target.

The downstream app owns its tool vocabulary, policy, credential verification,
caller mapping, grants and selection of deployable entrypoints. Operators own
reachability, identity infrastructure, tunnel credentials, supervision and
rollback. This change does not add a writer, event broker, service locator,
remote service proxy, protocol implementation or credential store.

## Decisions

### Declare a projection in the server role

Use `defineServerMcpPlugin.factory()` with declared services, optional resource
requirements and a cold `register` callback. The callback returns Effect
registration layers. It can combine toolkits and native skill resources with
`Layer.mergeAll`. A handler obtains the authenticated principal from request
context, calls `client.withInvocation` and passes only validated operation
inputs. Neither a model argument nor a transport session proves identity.

Keep one selected catalogue per MCP process. Reject ambiguous catalogues
before provisioning rather than merging audiences by accident. App membership
controls available operations. The current process selector takes every plugin
of a selected role. Each app has one definition and one process catalogue.
Use the same plugin when the audience and dependencies agree. Distinct app
definitions mean independent apps. Within one app, disjoint same-role subsets
require [HAB-151](https://linear.app/mateic/issue/HAB-151). A profile or a
different listener alone cannot remove private code from a bundle.

### Let Effect speak MCP

Use the installed Effect version's [server layers](https://effect.website/docs/v4/api/effect/ai/McpServer)
and [client](https://effect.website/docs/v4/api/effect/ai/McpClient). The
first tested revision is `2026-07-28`. Protocol adapters are explicit so a
deployment never silently expands its compatibility or session policy.
Registration uses `McpServer.toolkit` and `Toolkit.toLayer`. The author can
use native resources, middleware and result APIs without a Habitat copy of
the schema language. A tool result, argument failure and protocol error
remain distinguishable. Default declared failures can carry readable text
and Effect error metadata without `structuredContent`. A tagged error may
carry only its message and tag. Applications choose safe error messages.
Use native explicit results only when a concrete consumer needs that shape.

A generic projection of a service router would expose the wrong operations
and lack application policy. Importing an external OpenAPI host would also
make one compatibility path a prerequisite of every deployment. Independently
qualified companions retain their own lifecycle through the generic contract.

### Reuse the selected process

Derivation retains the registration callback in the private executable handoff.
Compilation checks its exact occurrence and keeps it out of portable data.
Provisioning and binding reuse the selected process and declared clients.
The adapter passes a bounded host operation to the harness. A native global
MCP middleware admits new handler roots. A nested service client inherits its
active continuation. Registration cleanup can read its declared resources
during drain. The host gets no ambient provider map.

The host builds registration layers before serving. Every HTTP request,
including discovery and session termination, passes the exact path, Host and
Origin checks and an application admission decision. Static discovery can
bypass handler middleware. A handler therefore cannot be the only guard.
Effect owns request parsing, schema validation, response encoding and
cancellation. Bun owns the listening socket. HTTP subscriptions remain off
for this initial host. Graceful stop waits for admitted work. The stdio host
uses an injected native Stdio layer. EOF closes its native lifetime and
notifies the entrypoint to stop the process. Diagnostics from the default
Effect logger go to stderr. Direct writes to stdout are forbidden for
applications sharing protocol pipes.

### Deploy the same capability

| Deployment | Selected target | Additional owner responsibility |
| --- | --- | --- |
| Local launch | Dedicated stdio entrypoint or guarded loopback HTTP | Supply local identity and enforce local access |
| Self-hosted | Protected Streamable HTTP endpoint | Verify the intended audience, grant and request limits at ingress |
| ChatGPT | Independently qualified private HTTP target | Run the official outbound tunnel client and verify the connector |

A tunnel attaches to a runnable target. It neither changes the tool contract
nor proves that the request is authorized. Use [OpenAI's tunnel guide](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
for client operation. The hosted process must use an authorized dependency of
the existing writer when state is exclusive. This release neither grants
access to private state nor proves a live connector. Qualify packaging,
identity, tunnel connectivity and actual calls independently.

## Risks / Trade-offs

- **An unselected implementation leaks into an artifact.** Compile distinct
  entrypoint import graphs and inspect the artifacts. Hiding a tool in a list
  cannot provide code isolation or deny a direct call.
- **A call outlives its client.** Prove cancellation inside the service,
  sibling survival and awaited finalizers. Keep resources through native
  stop and invocation drain, even after a diagnostic deadline.
- **An application grants more than intended.** Require positive HTTP
  admission. Refuse other hosts and origins before invoking that policy.
  Verify a restricted catalogue independently. Never treat a session ID as
  an authorization token.
- **Compatibility is inferred from discovery.** Exercise actual clients
  against each claimed transport, revision and result. Record untested
  combinations explicitly.

## Migration Plan

Keep the existing external companion available. Install the new SDK, choose
a synthetic service operation and compare its observable behavior in both
entrypoints. Switch the consumer's target only after its own authorization
and client fixtures pass. A rollback detaches the new target, awaits process
stop and restores the known-good entrypoint. It does not run two owners
against an exclusive store.

## Open Questions

[HAB-150](https://linear.app/mateic/issue/HAB-150) covers verified hosted
identities. [HAB-149](https://linear.app/mateic/issue/HAB-149) covers actual
tunnel connection and evaluation of other eligible client targets.
[HAB-152](https://linear.app/mateic/issue/HAB-152) checks what the bundler
includes independently of runtime selection. A process-local worker that
consumes a service has a separate lifetime from its MCP listener under
[HAB-153](https://linear.app/mateic/issue/HAB-153).
