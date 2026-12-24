## ADDED Requirements

### Requirement: A selected public API can admit browser WebSocket calls

A `server/api` plugin that selects WebSocket calls MUST declare a separate
native oRPC router with a literal upgrade path and a verifier. The Elysia owner MUST require an
explicit host opt-in for that selection. It MUST refuse ambiguous paths
before listening. An upgrade MUST match the selected path and trusted
browser origin and authority before verification. Missing or invalid
credentials MUST NOT produce a peer. Each successful connection has
exactly one app-verified caller. Reconnection MUST require admission
again. Frames MUST NOT set or replace the caller. The caller snapshot
MUST remain independent of the verifier's source object and immutable
across calls. A denied upgrade MUST retain its response through body
consumption or cancellation. Other protocols on unrelated HTTP routes
MUST retain their ordinary dispatch.

Habitat MUST keep router construction on the private selected-source path
and preserve the exact occurrence and its declared service, resource and
workflow capabilities. Socket calls MUST use their native oRPC signal
and the ordinary process invocation and Effect bridge. They MUST NOT
receive a synthetic HTTP request. The socket selection MUST NOT publish
HTTP operations, mirror HTTP routes or grant access to internal RPC.

#### Scenario: Two callers on the same listener

- **WHEN** two browsers establish separate verified connections and issue
  a call with the same request ID and conflicting identity hints
- **THEN** each service client sees the caller selected for its own peer
- **AND** cancelling one call leaves its sibling and the other peer usable

#### Scenario: Reserved route conflict

- **WHEN** a selected upgrade path overlaps publication, another selected
  upgrade path or a matching native HTTP route
- **THEN** the host refuses the mount before binding its address

#### Scenario: Untrusted request

- **WHEN** a browser omits its origin, uses a different authority, selects
  an undeclared path or fails the plugin verifier
- **THEN** no connection or procedure is admitted
- **AND** host and path rejection precede the plugin verifier

#### Scenario: A refused browser goes away

- **WHEN** a client aborts a streamed refusal and the response body is
  still handling cancellation at shutdown
- **THEN** storage remains available until that cancellation finishes
- **AND** no peer or procedure is created

### Requirement: The listener bounds and drains unary socket work

The listener MUST support overlapping unary calls on one peer without
serializing cancellation behind them. A finite per-peer admission limit
MUST retain capacity through descendant cleanup and refuse excess calls
without a waiting queue. Unsupported streams MUST NOT start unbounded
transmission. The host MUST bound incoming frame size and native buffered
output. A queued send MUST NOT be replayed. Delivery failure MUST close
the affected peer without declaring a domain result or retrying the call.

Stop MUST close intake, interrupt pending verification, terminate peer
admission and join dispatch, peer cleanup and the existing single graceful
native stop before provider release. A late verification result MUST NOT
open a peer. Native failure MUST NOT skip sibling cleanup. A deadline
MUST preserve the ongoing drain.

#### Scenario: A write completes while a read waits

- **WHEN** a browser issues a held read and a write on the same socket
- **THEN** the write can respond independently and the read can be cancelled
- **AND** a slot held by a cancelled invocation becomes available only after
  its last descendant releases it

#### Scenario: A slow reader loses a reply

- **WHEN** native sends queue and a later reply cannot be sent
- **THEN** the host closes that peer and keeps a second peer usable
- **AND** the service can answer a new authorized lookup for an accepted
  command without a transport replay

#### Scenario: A service outlives a shutdown deadline

- **WHEN** shutdown interrupts verification and closes a peer during an
  accepted write whose finalizer remains held
- **THEN** repeated stops share the native stop and report the ongoing drain
- **AND** the provider releases once after cleanup and a subsequent start
  can serve the same address
