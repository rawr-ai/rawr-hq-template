## ADDED Requirements

### Requirement: One selected trace owner per HTTP exchange

HTTP tracing MUST use only the selected process resource's active tracing lease. Choosing a sender or listener MUST NOT acquire a provider, change global instrumentation or grant telemetry to an application handler. The provider MUST revoke transport use when release begins. The application MUST retain its choice of stable service identity and its existing export policy.

#### Scenario: Only one process acquired tracing

- **WHEN** a process that acquired tracing shares a host with a disabled, logs-only or degraded selection
- **THEN** the latter selection creates no Habitat HTTP spans, injects no remote parent and accepts no remote trace context through the selected adapter
- **AND** the original owner remains usable, including on an independent native route

#### Scenario: A retained link outlives its owner

- **WHEN** a caller uses a retained link after the owning process releases its trace selection and a new one starts
- **THEN** the retained Fetch adapter cannot emit a Habitat CLIENT span through the new owner or propagate its context
- **AND** host-wide native oRPC instrumentation may still observe the caller's operation
- **AND** the telemetry lifecycle does not replace the result of the HTTP operation
