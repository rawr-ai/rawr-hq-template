## ADDED Requirements

### Requirement: Attach a selected MCP catalogue to an existing HTTP listener

A server entrypoint MUST be able to attach its selected native MCP catalogue to
one exact path on a listener the application already owns. The host owns
authority and Origin checks, body limits, routing, response framing and
capacity. Habitat MUST enforce the selected path and require explicit admission
on each eligible request. The host MAY map evidence it verified for this
request to the same caller binding used by the native HTTP listener. A stale
callback MUST fail before admission. Mounting MUST finish attaching before
readiness and unwind a failed attachment. Stop MUST detach the route once
without closing the listener or changing another registration.

#### Scenario: One listener serves health and MCP

- **WHEN** an entrypoint attaches a catalogue beside a health route
- **THEN** the host can forward a request using its already verified caller
- **AND** listing and direct invocation use the current caller and selection
- **AND** changing the entrypoint to trusted stdio requires no HTTP identity

#### Scenario: A route is replaced

- **WHEN** the stopped catalogue's callback receives another request after a new mount
- **THEN** it refuses the request without consulting either admission policy
- **AND** the new registration and the health route remain available

#### Scenario: A route conflicts with an existing registration

- **WHEN** the host refuses attachment because the path is occupied
- **THEN** startup fails and releases the attempted mount
- **AND** no existing handler is replaced or stopped

### Requirement: An attached MCP exchange settles its own work

The attached transport MUST preserve progress and demand-driven delivery.
Cancellation of the request, host work, response reader or mount MUST reach
cooperating work. Habitat MUST join each admitted handler and its tracked
service descendants before rejecting dispatch, returning a bodyless response,
closing or erroring its response stream, or settling the cancellation that
started source cleanup. A verifier's refusal belongs to the host once returned.
A canceled verification MUST settle and discard any late response.

The host MUST drain the original response or await the first cancellation it
initiates before releasing its permit. On stop, Habitat MUST terminate live
exchanges, including unread responses, and join them before registration
and provider release. Siblings MUST be able to finish independently.

#### Scenario: The client leaves before headers

- **WHEN** an admitted service is still finalizing after a disconnect
- **THEN** the exchange cannot release its single work slot until that service settles
- **AND** another exchange with independent capacity can finish

#### Scenario: A progress response loses its consumer

- **WHEN** a progress event reaches the client before the service finishes
- **AND** the host cancels the reader or the body fails
- **THEN** cancellation reaches the service and terminal settlement waits for its cleanup
- **AND** a subsequent request can reuse the released capacity

#### Scenario: Stop encounters an abandoned response

- **WHEN** the host has locked a response and will never pull again
- **THEN** stop can cancel the underlying response without the host releasing its reader
- **AND** handler and service cleanup finish before registration and provider release
