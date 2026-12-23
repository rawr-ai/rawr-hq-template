## 1. Locations and pin

- [x] Admit SSH locations, remote workspaces, and the selection pin in the CLI and service.
- [x] Run every location's preflight before the first convergence command and stop at the first failed location.
- [x] Verify remote targets, classifications, and selection before accepting a remote result.

## 2. Transport

- [x] Keep SSH dispatch in the status and sync handlers and classification in pure policy.
- [x] Bound SSH connection setup and output, and detect a lost connection
  without setting a deadline for the remote batch.
- [x] Prove POSIX argument delivery through a real shell and local-only client compatibility.

## 3. Delivery

- [x] Run owning-project checks and submit the frozen slice for review and
      Graphite integration. Frozen source `feaedffbcc1e75bcda606ddeeabdec91c7c4b9a8`
      passed independent Sol and Opus review and the full uncached repository
      check covering 41 projects and 114 dependent tasks.
      [SSH sync integration #1059](https://github.com/rawr-ai/rawr-hq-template/pull/1059).
