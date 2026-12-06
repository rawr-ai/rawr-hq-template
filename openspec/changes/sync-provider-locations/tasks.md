## 1. Locations and pin

- [x] Admit SSH locations, remote workspaces, and the selection pin in the CLI and service.
- [x] Run every location's preflight before the first write and stop at the first failed location.
- [x] Verify remote targets, classifications, and selection before accepting a remote result.

## 2. Transport

- [x] Keep SSH dispatch in the status and sync handlers and classification in pure policy.
- [x] Bound SSH connection setup and output, and detect a lost connection
  without setting a deadline for the remote batch.
- [x] Prove POSIX argument delivery through a real shell and local-only client compatibility.

## 3. Delivery

- [ ] Run owning-project checks and submit the frozen slice for review and
      Graphite integration.
