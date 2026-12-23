## MODIFIED Requirements

### Requirement: Native host acceptance exercises actual mechanisms

Oclif acceptance MUST use a real built and installed child process, selected
topic inventory and public host path; prove output flush, native error/exit
classification, cancellation, stop ordering and no surviving handles. It MUST
NOT substitute an alternate launcher. Elysia acceptance MUST prove graceful
stop with an admitted gated request, refused new connection and no early release.

Native Inngest Serve/Connect acceptance MUST use SDK 4.28.0, Bun 1.5.0, and
disposable Dev Server 1.59.0 with separate native app IDs for each transport.
Before startup the fixture MUST check the executing Bun version, the SDK
resolved by the native client and the native server's reported release against
the repository pins. The receipt MUST use observed versions.
It MUST prove actual retry, memoization, history, replay re-entry and real
cancellation semantics. A memoized step does
not rerun its Effect callback; an un-memoized attempt may. Native cancellation
does not interrupt an already active step, and Habitat MUST NOT invent a signal.
Serve tracks admitted handler settlement. Both transports track finite native
request attempts through native `wrapRequest` and retain actual managed-step
leases, not outer authored Promises that may suspend for replay. Connect keeps
its native default-worker mode, has zero shutdown-listener delta, and waits for
that scoped drain after native close before releasing resources. Native
close/flush is not proof of delivery; local Dev Server evidence is not Cloud
or production-deployment qualification.
No mock worker, protocol emulator, effect-inngest or custom retry engine substitutes.

Web acceptance MUST exercise real build output and its native mount handoff.
No browser managed runtime exists without a selected browser resource.
Native MCP acceptance MUST exercise one declared server plugin and selected
service on real stdio and Streamable HTTP entrypoints from installed public
faces. It MUST verify tool discovery, argument refusal before the service,
a successful operation returning a selected provider value, a declared
failure and ordered release on each transport. HTTP MUST prove overlapping
caller isolation and cancellation inside the service. Stdio MUST prove an
active operation observes interruption under the selected interrupt-on-EOF policy.
Each claimed protocol and transport combination MUST have direct evidence.
Standalone acceptance MUST NOT imply shared-listener, hosted authentication
or live connector acceptance.

External MCP companion acceptance remains conditional on an independent
package artifact attached through the public generic harness contract.
A copied application artifact, a second protocol implementation or a new
MCP kind or role MUST NOT be introduced.

#### Scenario: A real oRPC request aborts

- **WHEN** an Effect-backed native request is aborted
- **THEN** the official bridge owns interruption and native outcome reconciliation
- **AND** resources release after native settlement with no duplicate Effect runner

#### Scenario: Inngest resumes native replay

- **WHEN** a completed memoized step is replayed
- **THEN** native registration/replay returns the stored result without entering ProcessExecutionRuntime
- **AND** finite native request attempts and active managed steps remain tracked even if a native lease is no longer renewed, without awaiting a replay-suspended outer Promise

#### Scenario: A companion package is unavailable

- **WHEN** no qualified independent external MCP artifact exists
- **THEN** the companion remains unqualified and the native MCP path is assessed separately
- **AND** the required import-safe generic companion-harness interface and core release proceed independently

#### Scenario: A tool calls a selected service over two transports

- **WHEN** the same plugin runs as a stdio child and as an HTTP listener
- **THEN** clients discover the selected tool and a valid call obtains the selected provider result
- **AND** each host uses its own verified caller context, even if arguments claim another identity
- **AND** invalid arguments never enter the service and declared failures remain tool failures
- **AND** stdio diagnostics leave every protocol frame readable and EOF permits ordered process release

#### Scenario: Two callers overlap during cancellation

- **WHEN** one HTTP client cancels after its tool enters the selected service while another call is active
- **THEN** that service invocation runs its interruption finalizer and the sibling returns its own result
- **AND** unauthorized HTTP discovery and a direct tool call both fail without entering the service
- **AND** providers remain available until native cleanup and admitted operations settle

#### Scenario: The local native tools differ from the pinned versions

- **WHEN** Bun, the resolved SDK or the native server reports a different release,
  or the executable is absent or a launcher script
- **THEN** acceptance fails before the server starts
- **AND** no successful native receipt is issued

#### Scenario: An installed consumer presents a protected catalogue

- **WHEN** a public consumer mounts a selected catalogue behind the HTTP verifier
- **THEN** acceptance MUST check current callers on overlapping calls and reused sessions, refusal before discovery, revocation and cancellation
- **AND** an ordinary startup and API consumer MUST remain independent of the explicit native MCP import
