## ADDED Requirements

### Requirement: A web handler can request a finite idle allowance

The web Effect context MUST provide a synchronous
`context.trySetIdleTimeoutSeconds(seconds: number): boolean` beside
`context.resources`. The application owns admission, the duration and the
fallback response. The operation MUST accept only integer seconds from 1
through 255 and return true only after a live host successfully sets the
original request's idle allowance. It MUST return false on invalid input,
host failure, unavailable isolation, abort or handler completion. It MUST NOT
change listener defaults, application deadlines or the response body lease.

#### Scenario: An admitted HTTP/1.1 request stays quiet

- **WHEN** a handler grants its admitted request 70 seconds and sends nothing for 16 seconds
- **THEN** the stock Bun listener permits the response to complete
- **AND** concurrent routes, denied requests and the next request on the same connection retain ordinary idle limits

#### Scenario: A host cannot isolate an allowance

- **WHEN** the host omits the binding or serves a shared or unknown transport
- **THEN** the setter returns false without changing the connection timer
- **AND** handlers can choose different immediate fallback responses without starting quiet work

#### Scenario: A retained setter outlives the handler

- **WHEN** the request aborts or its handler succeeds, fails or is interrupted
- **THEN** subsequent calls through a retained setter return false without touching the host
- **AND** any response body retains its applied allowance and scoped resources through native settlement and cancellation cleanup
