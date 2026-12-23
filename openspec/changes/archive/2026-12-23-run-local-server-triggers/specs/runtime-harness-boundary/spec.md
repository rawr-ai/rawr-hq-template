## ADDED Requirements

### Requirement: Own a process-local change subscription and serial requests

The selected local harness MUST defer work until all native mounts succeed. It MUST open the application's scoped Effect subscription with only declared resource access and wait for its active read end before invoking the handler. It MUST request one immediate pass and await settlement before each later request. Only a wake on the returned dequeue may request another pass. The application owns buffering, retry, identity and work selection. The harness MUST distinguish mounting, liveness and first-success readiness and MUST expose unexpected terminal failure without disclosing the source or invocation error.

#### Scenario: A change arrives during the first pass

- **WHEN** the app retains one pending wake and publishes during a held initial pass
- **THEN** a single follow-up runs after that pass settles and the handlers never overlap
- **AND** no new work occurs while the source is idle

#### Scenario: A recoverable pass fails

- **WHEN** the initial pass fails with a typed error
- **THEN** the subscription remains live and readiness waits for a later successful pass
- **AND** the host does not invent a retry trigger

#### Scenario: A listener cannot continue

- **WHEN** subscription fails, its queue closes unexpectedly, or the local driver terminates with a defect
- **THEN** liveness and readiness fail for that owner even if a sibling answers requests
- **AND** terminal state cannot be mistaken for another wake

#### Scenario: A buffered queue stops accepting changes

- **WHEN** the source begins closing with an item still buffered and an active pass
- **THEN** liveness and readiness fail before the buffer drains and no new pass starts
- **AND** immediate shutdown interrupts the current pass while graceful failure permits it to settle

#### Scenario: Multiple occurrences join the same local owner

- **WHEN** the process selects two local occurrences with different identities
- **THEN** each subscribes and executes independently and readiness waits for both first successes
- **AND** a later typed failure reports a warning until recovery without losing that first success

#### Scenario: Startup rolls back or a subscription is pending

- **WHEN** a later mount fails
- **THEN** no local work has started and the mounted prefix rolls back
- **AND** after successful mounting the process can stop even while subscription acquisition is pending

#### Scenario: Shutdown contends with an interactive request

- **WHEN** the process stops with a pass running and an interactive request waiting on the same lock
- **THEN** closing admission prevents another pass and signals the local owner before waiting on native stops in either order
- **AND** the owner joins the active call and all its admitted service descendants before releasing the subscription
- **AND** a shared provider can keep a separate admitted borrower alive after local unsubscribe
- **AND** an admitted interactive request can finish before ordinary provider release
- **AND** concurrent stops share settlement and a missed deadline never permits early release
