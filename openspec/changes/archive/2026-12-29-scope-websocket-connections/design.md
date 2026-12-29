## Context

Verification belongs to the upgrade request. An application lease can
span many calls on one open connection, including idle time. Each call
still gets fresh invocation clients and cancellation. One verified
caller can have several connections.

## Goals / Non-Goals

Let the application acquire a resource after native open and withdraw
that peer at any time. Services decide eligibility, ordering and recovery.
The plugin selects the public close reason. Tab quotas, idle timers and
byte limits are separate concerns.

## Decisions

**Use one scoped Effect per open.** The optional `webSocket.open` receives
the verified caller, declared capabilities, a connection signal and
`withdraw({ code, reason })`. Return the Effect directly so Habitat can
keep its scope alive. A small result such as `{ id }` lets each procedure
identify its own lease through `context.connection`. Keep the callback
local to that connection. A scoped registration or watcher can call it
when the application decides to withdraw access. Service calls carry the
lease data.

**Removal test.** Without this scope, two idle peers with identical
claims have no post-upgrade owner for their distinct leases. Admission
cannot know whether the upgrade will succeed. Per-call acquisition leaves
gaps between calls. A hook returning only void would also force the plugin
to correlate calls with a separately stored binding.

**Reuse call admission.** Pass frames to native oRPC in wire order. An
early call occupies a regular slot while it waits for the binding. A
cancellation can still reach it when all slots are occupied. A second
frame queue would need its own limits and cancellation decoder.

**Withdraw synchronously.** Invalidate the exact peer before invoking
code that can re-enter the host. Check that same peer immediately before
native send, with no intervening await. A procedure check misses the time
oRPC spends encoding its reply. Bun accepts a buffered send (`-1`) once.
Withdrawal cannot recall it, and drain must never replay it.

**Join one completion.** Stop dispatch and signal cancellation. Settle
acquisition and keep the binding available through admitted calls and
their finalizers. The host tracks reply encoding separately. A procedure
should return a result that can be encoded after its lease ends.

Close the connection scope to interrupt scoped watchers.
Joining a watcher first can deadlock if only scope closure interrupts it.
Keep the admitted continuation valid for release. Join any outstanding
native descendants before provider disposal, since an interrupted watcher
can finish before its service call does. Repeated close paths share this
completion.

## Risks / Trade-offs

The application may decide to revoke access before its notification
reaches the host. Services still check current authority. Returning from
`withdraw` establishes that the peer can no longer dispatch or send. It
does not prove cleanup, browser receipt or rollback. Late acquisition can
delay shutdown past its deadline. Its result must be released without
making the peer active again.
