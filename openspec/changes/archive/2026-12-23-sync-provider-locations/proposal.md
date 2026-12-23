## Why

Operators manage the same curated agent plugins on several machines. One
on-demand `habitat agent plugins sync` should converge local and SSH provider
homes from one reviewed selection, without a scheduler or a separate
operator program.

## What Changes

- Status and sync targets may name an SSH location with its remote content
  workspace. The CLI accepts `provider=ssh://[user@]host[:port]/home` targets,
  one `--remote-workspace` per SSH destination, and `--selection-pin`.
- Each SSH location runs the same lifecycle operation on that host, pinned to
  the invocation's selection. Every location passes both preflight rounds
  before the first convergence command.
- If the SSH connection drops during an apply, the result marks the affected
  targets uncertain and reports that the remote sync may still be running.

## Capabilities

- Modified `agent-provider-deployment`.

## Impact

The Providers service adds an optional child-process dependency, used only
for SSH locations. Local targets, disposable tests, and existing callers keep
their behavior.
