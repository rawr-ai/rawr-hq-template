## ADDED Requirements

### Requirement: Status and sync converge explicit SSH locations under one selection

A status or sync target MAY name an SSH location: a destination, an optional
port, the remote content workspace, and an optional bounded ordered list of
canonical absolute executable search-path directories prepended to the remote
command's `PATH` (leaving the default remote `PATH` unchanged when omitted).
The same lifecycle operation on that host MUST serve each SSH location through
one non-interactive SSH command constrained by the invocation's
selection pin. The service MUST accept a remote result only when it reports the
requested targets, consistent classifications, and the pinned selection.
Disposable test targets MUST remain local.

The selection pin MUST bind the release-set digest, marketplace identity,
repository URL, tag revision, and sparse paths. When a caller supplies a pin
that differs from the reviewed selection, every target MUST be `Blocked` before
native work.

Sync MUST complete both preflight rounds for every local and SSH target before
any target is written. It MUST then write local targets first and SSH
locations in canonical order. The first location that is not converged or
changed MUST stop the run, and every later target MUST report `NotAttempted`.

When an SSH apply started but its exit was not observed, every target applied
at that location MUST be `Uncertain`, and the issue MUST state that the remote
sync may still be running. SSH MUST bound connection setup, use server
liveness probes, and bound captured output. SSH MUST honor the destination's
configured OpenSSH host-key policy. The remote lifecycle MUST own operation
limits for each batch.

A client without the child-process resource MUST serve local targets and MUST
report SSH targets unavailable without native mutation.

#### Scenario: Mixed locations converge under one pin

- **WHEN** a dry run over local and SSH targets reports a selection pin and the
  apply reuses that pin
- **THEN** the dry run writes nothing, the apply converges every location from
  the same selection, and a repeat sync performs no mutation

#### Scenario: A remote blocker prevents every write

- **WHEN** any SSH location blocks or cannot be inspected during preflight
- **THEN** no local or remote target is written

#### Scenario: The SSH session is lost during apply

- **WHEN** a remote apply starts and its exit is not observed
- **THEN** that location's applied targets are `Uncertain` with a
  still-running notice, and later locations report `NotAttempted`
