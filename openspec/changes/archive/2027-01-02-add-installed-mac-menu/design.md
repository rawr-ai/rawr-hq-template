## Context

A Mac user launches a bundle from Finder. Launch Services may tell the existing
application to reopen. A separate instance can also launch its own helper.
Only the process that acquired ownership may serve. Only its retained parent
may request that it stop.

## Goals / Non-Goals

Provide one installed launch for a web root, including one shared with
internal RPC. Preserve exact process selection. Reuse the app's web assets,
admission, readiness, service boundaries and finalization. Offer the same
verified address to native product controls.

General desktop handlers, app windows, custom command protocols, external
supervisors, remote URLs, signing and product settings remain outside this
change.

## Decisions

### Select the existing process

The installed entry calls `runMacMenu(entry, options)`. Its internal
composition resolves the original plugin occurrences before adding the stock
desktop declaration and driver. The original app, profile and role selection
remain available for other starts. Select one web owner by descriptor identity.
Two registrations on that object can serve web and internal RPC together.
A new desktop role must never accidentally include a background task.

### Keep recovery independent of startup

The AppKit shell installs its controls before starting the fixed helper.
The private mount consumes one lowered Open model with no executable body.
A main-thread acknowledgement stages that model with Open disabled. The
process may still fail or be cancelled. Publication follows startup, readiness,
a verified loopback browser response and any additional product check.
The installed runner owns this last step because a mount cannot wait
for the startup it is helping complete.

### Assign one instance to one start

The selected entry describes a program. A fresh instance identifies one live
start of it. Use an exclusive per-user reservation for that app and retain it
through finalization. Both paths use the same compilation and descriptor
checks as `startApp`. Only the owner provisions the prepared process.
Compare selected service and provider identities alongside the original
topology and listener choices. Keep configuration values out of the record.
A borrower verifies the installed release, active
publication and web destination each time it needs the address, including
after an asynchronous product check. Resolve can only observe. Only a new
launch or explicit Retry after loss may acquire ownership.

Withdrawal is terminal for that start. A transient verification failure on a
still-owned child can be retried only against that child. A failed borrowed
Open clears its authority until an explicit Retry. A lost request cannot
upgrade a borrowed editor into an owner allowed to change settings.

### Let the product act only on its own start

Reopen normally takes the same path as Open. A native product control may
consume that event to present its own controls. It receives no address.
Capture the start generation before a settings dialog. A change requires the
same owned generation or a completed failure after reserved startup. Drain
the helper and acquire its reservation exclusively before applying a change.
Refuse if another process wins the gap. Quit cancels a pending change and
joins an accepted one. Retry never repeats the change. The product supplies
the settings operation and decides whether to start again.

### Settle at the right boundary

Quit cancels a pending launch. During a running session the shell invalidates
Open synchronously, drains its resolver and closes its own pipe. Stop revokes
the publication before draining accepted operations. A child-initiated withdrawal
invalidates the same native binding. The native handle joins detachment and
the process joins all native stops before disposing providers. The shell
waits for matching child exit, including inside AppKit's deferred termination
loop. An expired timer proves neither exit nor resource release.

## Risks / Trade-offs

- A release-only launcher cannot notice a menu retiring while a web listener
  survives. A live mount gives the missing signal without an action server.
- A browser handoff can never be recalled after the final verified check.
  Keep the last check as close as possible to native dispatch.
- Deliver Swift source to let products use their own app identity,
  additional commands and signing process. Check the packaged files on
  every host and run the native launch proof on macOS. The Mac test uses one
  locally staged identity with no user data, visible menus or default browser.
- Only this fixed menu is covered. The wider D-4 qualification for authored
  handlers remains open.
