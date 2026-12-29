## ADDED Requirements

### Requirement: A public WebSocket can own a resource per opened peer

The process MUST run the selected public API plugin’s optional
`webSocket.open` Effect once per admitted native open with the verified
caller, declared capabilities, connection signal and a synchronous
`withdraw` function for that peer. Procedures MUST wait for successful
acquisition and receive its inferred result as `context.connection`.
Each call MUST retain its own invocation clients and cancellation.

#### Scenario: Admission without open

- **WHEN** verification refuses a request, upgrade fails or shutdown wins before open
- **THEN** no connection resource is acquired

#### Scenario: A plugin omits open

- **WHEN** an existing socket accepts a call without declaring `open`
- **THEN** the procedure runs without a connection binding or any additional handshake

#### Scenario: Early calls fill the available slots

- **WHEN** acquisition is pending and calls reach the existing per-peer limit
- **THEN** excess calls are refused and cancellation can still free a waiting slot
- **AND** after acquisition only the remaining live calls can enter procedures

#### Scenario: Acquisition fails

- **WHEN** the open Effect fails with calls waiting
- **THEN** the host closes that peer without dispatching those calls
- **AND** cleanup runs for resources already acquired while other peers stay usable

### Requirement: Withdrawal ends delivery to exactly one peer

The host MUST act synchronously when the application first calls
`withdraw({ code, reason })` on a live peer. It MUST remove that
peer's right to dispatch new calls and send replies before invoking any
reentrant cleanup. It MUST signal cancellation and request native close
with the application's valid code and reason. Repeated or stale withdrawal
MUST have no effect. The host MUST check the exact peer after encoding,
immediately before native send. Withdrawal MUST NOT undo a service decision
or replay a reply that native send already accepted.

#### Scenario: Two connections share the same caller

- **WHEN** the application withdraws an idle connection and opens a replacement for the same caller
- **THEN** the old peer closes once with the selected code and reason
- **AND** a late close and repeated withdrawal for the old peer leave both the replacement and its sibling usable

#### Scenario: Withdrawal occurs during encoding

- **WHEN** a service accepts an operation and the application withdraws the peer while its computed reply is still encoding
- **THEN** resuming encoding makes zero native send attempts for that reply
- **AND** an authorized sibling can look up the accepted result by ID without repeating the operation

#### Scenario: Enqueue occurs first

- **WHEN** native send accepts a reply under backpressure and withdrawal follows
- **THEN** the host makes exactly one send attempt even if drain fires later

### Requirement: One drain owns the opened connection through cleanup

Disconnect, withdrawal, transport failure and host shutdown MUST converge
on one cleanup per peer. The process MUST retain the binding through
admitted calls and their descendant finalizers. It MUST close the
connection scope to interrupt scoped watchers, release acquired resources
once and join remaining native work before disposing providers.

#### Scenario: Acquisition succeeds after close

- **WHEN** a peer closes during acquisition and shutdown starts before acquisition succeeds
- **THEN** the late binding is released once without admitting a call or reviving the peer
- **AND** shutdown waits for that release

#### Scenario: An idle watcher needs scope closure to exit

- **WHEN** an idle peer disconnects while a scoped watcher waits for a notification
- **THEN** closing the scope interrupts the watcher without requiring a notification
- **AND** provider disposal waits for the watcher's underlying service cleanup even if the watcher has already exited

#### Scenario: A descendant outlives a shutdown deadline

- **WHEN** a call or watcher is still cleaning up after the shutdown deadline
- **THEN** repeated stop joins the original drain and the provider stays available
- **AND** completion after cleanup preserves the fact that the deadline was exceeded
