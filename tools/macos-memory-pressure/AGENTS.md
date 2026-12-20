# macOS memory pressure workbench

## Purpose

Test how a local observer identifies memory pressure and records recovery.

## Scope

This directory owns the Swift sampler, episode logic, private checkpoint,
foreground command and synthetic checks. It is a repository development tool.

## Boundaries

Keep the tool independent of network services, credentials, agents and host
configuration. Keep installation, workload control, durable event admission
and notification outside this workbench.

## Behavior

Preserve episode identity across retries on the same boot. Require fresh
evidence after a gap or restart. Keep the latest paging interval separate
from the local recovery interval. Preserve the limits on bytes and receipts.

## Concepts

An episode starts on warning or critical pressure. A local receipt records
one transition. Only the receiving service can confirm delivery.

## Flow

A native snapshot or a synthetic frame enters the same observer. A transition
updates the checkpoint. Inspection reads the committed record.

## Interfaces

Use the foreground commands and private state directory described in the
[workbench guide](README.md). Keep synthetic and native state separate.

## Routing

Return to the [platform router](../../AGENTS.md) for repository checks and
the [ownership guide](../../AGENTS_SPLIT.md) for distribution decisions.

## Validation

Run `sh tools/macos-memory-pressure/check.sh` on macOS with the system Swift
compiler. Use synthetic frames only. Keep binaries, checkpoints and any
native observations outside the repository. The `habitat` Nx project
enforces router placement and shape.
