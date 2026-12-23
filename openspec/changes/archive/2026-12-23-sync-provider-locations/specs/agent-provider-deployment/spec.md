## ADDED Requirements

### Requirement: Status and sync converge explicit SSH locations under one selection

Status and sync MUST support explicit SSH target locations. Each location names
a destination, an optional port, the remote content workspace, and an optional
bounded ordered list of canonical absolute executable search-path directories
prepended to the remote command's `PATH`. Omitting the list preserves the
inherited remote `PATH`. The same lifecycle operation on that host MUST serve
each SSH location through one non-interactive SSH command per dispatched phase,
constrained by the invocation's selection pin. The service MUST accept a remote
result only when it reports the requested targets, consistent classifications,
and the pinned selection. Disposable test targets MUST remain local.

The selection pin MUST bind the release-set digest, marketplace identity,
repository URL, tag revision, and sparse paths. When a caller supplies a pin
that differs from the reviewed selection, every target MUST be `Blocked` before
native work.

When sync needs to apply changes, it MUST complete both preflight rounds for
every local and SSH target before issuing any convergence mutation. Remote Codex
apply preparation MUST use a separate, pinned request that cannot apply the
plan. Native startup during preparation can write to the target home. Sync MUST
require the peer to confirm that preparation mode and supply disabled-member
preservation evidence bound to the target and selection. Apply MUST recheck
that evidence before mutation. The run MUST stop before applying changes if
preflight rejects the mode or evidence.

Sync MUST apply changes to local homes first and then SSH locations in canonical
order. The first location with a `Failed`, `Blocked`, `Uncertain`, or
`NotAttempted` apply result MUST stop the run, and every later target MUST report
`NotAttempted`.

When an SSH apply started but its exit was not observed, every target applied
at that location MUST be `Uncertain`, and the issue MUST state that the remote
sync may still be running. SSH MUST bound connection setup, use server
liveness probes, and bound captured output. SSH MUST honor the destination's
configured OpenSSH host-key policy. The controller MUST keep the SSH input
stream open for remote sync, and the remote lifecycle MUST cancel when it
detects input loss. A transport failure can delay detection, and cancellation
does not undo completed writes. The remote lifecycle MUST own operation limits
for each batch.

A client without the child-process resource MUST serve local targets and MUST
report SSH targets unavailable without native mutation.

#### Scenario: Mixed locations converge under one pin

- **WHEN** a dry run over local and SSH targets reports a selection pin and the
  apply reuses that pin
- **THEN** the dry run issues no convergence commands, the apply converges
  every location from the same selection, and a repeat sync issues no
  convergence commands

#### Scenario: A remote blocker prevents convergence mutations

- **WHEN** any SSH location blocks or cannot be inspected during preflight
- **THEN** no local or remote convergence command is issued

#### Scenario: The SSH session is lost during apply

- **WHEN** a remote apply starts and its exit is not observed
- **THEN** that location's applied targets are `Uncertain` with a
  still-running notice, and later locations report `NotAttempted`
