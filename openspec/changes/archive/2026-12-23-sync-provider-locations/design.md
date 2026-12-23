## Context

This note records the shipped design at archive time. An operator runs one
command against several provider homes. Those homes can be on different
machines, each with its own workspace and native provider installations.

## Decision

Keep one planner in the lifecycle service. The controller groups targets by
location and sends each remote group to the same installed command through
SSH. The peer inspects its own homes. Both sides check the selection pin
and the controller verifies that the peer answered for the requested targets.
This keeps remote paths, provider lookup and permission checks on the host
where they apply.

```text
status      resolve selection → inspect each location → verify replies
preview     observe targets → revalidate selection and tag → report the plan
apply       prepare all locations → revalidate → final preflight
            → apply locally → apply remaining locations in order
```

The public preview protects Codex inventory from writes. Pinned apply
preparation is a distinct request. It cannot execute the plan, but native
startup can write to the target home. Only the apply path can rely on the
peer's preservation evidence after checking the target and selection again.

## Failure and recovery

An SSH connection can fail after a remote write. The controller keeps the
input stream open so that the peer can cancel work on disconnect. Without
a confirmed exit, the controller records uncertainty and skips later
locations. It cannot assume cancellation undid a completed write. Inspect
the remote state before retrying the same selection.

The [location implementation](https://github.com/rawr-ai/rawr-hq-template/pull/1059),
[guarded Codex preview](https://github.com/rawr-ai/rawr-hq-template/pull/1082),
[preservation checks](https://github.com/rawr-ai/rawr-hq-template/pull/1084)
and [disconnect handling](https://github.com/rawr-ai/rawr-hq-template/pull/1090)
record the evolution of this contract.
