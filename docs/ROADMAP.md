# Habitat roadmap

## Current focus

Make it easier to take a service from a first command to several callers
without moving its business rules. Readers should be able to see which
operations each caller can reach, where a dependency is chosen and what
changes when a process stops. [Follow Greeting](product/understand-habitat.md)
for a working example and [trace a plugin call](system/plugin-invocation.md)
for the other entry points.

To see what works in a release, use the [application guides](product/README.md)
and the matching CLI and SDK. The [design philosophy](system/HABITAT_DESIGN_PHILOSOPHY.md)
describes the criteria for adding a platform capability. The
[runtime specification](system/HABITAT_RUNTIME_REALIZATION.md) describes
how selection becomes a running application.

## Near-term milestones

- Help application authors find the right example for the versions their
  workspace selects and carry a change through its checks and upgrade.
- Make feedback on a small edit cheaper while preserving the independent
  checks that catch missing dependencies and misplaced source.
- Connect deployment choices to the processes and resources a team
  actually runs. Each application team decides when to adopt and how to
  validate a release.

## Earlier work and open questions

The [SDK assessment](projects/habitat-sdk-recovery/README.md),
[runtime implementation checkpoint](projects/habitat-runtime-realignment/IMPLEMENTATION.md)
and [deferred capabilities](projects/habitat-runtime-realignment/deferred-capabilities.md)
record earlier decisions, including the 0.6.0 baseline. Evaluate follow-up
work on durable storage, desktop and agent hosts, observability or external
plugin sources against the current [architecture](system/HABITAT_ARCHITECTURE.md)
and the [accepted runtime behavior](../openspec/specs/app-runtime-realization/spec.md).
A release of Habitat establishes the package behavior each consumer can test.
The consumer owns its rollout.
