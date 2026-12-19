## MODIFIED Requirements

### Requirement: Native host acceptance exercises actual mechanisms

Oclif acceptance MUST use a real built and installed child process, selected
topic inventory and public host path; prove output flush, native error/exit
classification, cancellation, stop ordering and no surviving handles. It MUST
NOT substitute an alternate launcher. Elysia acceptance MUST prove graceful
stop with an admitted gated request, refused new connection and no early release.

Native Inngest Serve/Connect acceptance MUST use SDK 4.28.0, Bun 1.5.0, and
disposable Dev Server 1.57.0 with separate native app IDs for each transport.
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
An external MCP companion is conditional on an independent package artifact
attached through the public generic harness contract. No vendored Magic
artifact, direct Habitat MCP SDK server, new MCP kind/role or prompts claim is
admitted; absence does not block the core runtime.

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
- **THEN** its condition is recorded unsatisfied without an MCP release claim or internal substitute
- **AND** the required import-safe generic companion-harness interface and core release proceed independently

#### Scenario: The local native tools differ from the pinned versions

- **WHEN** Bun, the resolved SDK or the native server reports a different release,
  or the executable is absent or a launcher script
- **THEN** acceptance fails before the server starts
- **AND** no successful native receipt is issued
