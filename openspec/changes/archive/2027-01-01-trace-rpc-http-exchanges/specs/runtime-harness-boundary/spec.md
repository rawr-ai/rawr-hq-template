## ADDED Requirements

### Requirement: A selected unary HTTP link and listener correlate the actual exchange

An app MUST be able to select tracing once on a native oRPC Fetch link and independently on an Elysia listener. A selected sender MUST clear inherited W3C trace context and baggage. With live tracing and an explicit peer it MUST send only the CLIENT span's trace parent to that exact HTTP(S) origin. It MUST check the resolved origin on each call, refuse a mismatched peer before transmission and refuse redirects. A selected listener MUST decide parentage once after admission, before RPC dispatch. A remote parent MUST require explicit trust. No trace field confers an application grant.

#### Scenario: Two concurrent calls share a selected peer

- **WHEN** overlapping unary calls complete with success and a declared 403 across two traced processes with distinct service names and trusted propagation
- **THEN** each request has a separate CLIENT and exactly one SERVER with the wire trace ID and the CLIENT's span ID as direct parent
- **AND** its operation and local service work descend from that SERVER without additional HTTP edges
- **AND** the 403 marks the client as an error while the server reports no transport error

#### Scenario: A fault or cancellation occurs

- **WHEN** an operation produces HTTP 500 or a caller cancels an admitted request
- **THEN** a 500 marks both HTTP spans as errors
- **AND** cancellation preserves the original request signal, teardown and native caller outcome without turning an intentional client abort into a transport fault

#### Scenario: Local policy or a missing parent

- **WHEN** the sender selects no propagation destination or the listener declines the inbound parent
- **THEN** the receiving operation cannot reconnect to the caller through oRPC extraction
- **AND** the application still receives the original Fetch request with its own headers and signal
- **AND** restoring both selections restores the direct pair without changing unrelated native routes
