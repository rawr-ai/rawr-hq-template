## Why

A local web application can start on a Mac but its user has to keep a terminal
open or its author has to write a launcher. The same commands need to work
from both a menu and fallback controls when the menu item is hidden.
A packaged process can exit before it sends any response. A second launcher
can find a healthy existing process that it has no right to shut down.

## What Changes

- Select a stock Open command on the existing installed web process and carry
  the menu model through the desktop surface and native mount.
- Ship shared AppKit source, a stock launcher and an installed entry runner.
  Stage the controls while starting. Enable Open after verifying the bound app.
- Keep Retry and Quit available when the process fails. Keep the same authority
  checks for other native controls that need a verified browser address.
- Let products consume a reopen and change settings after an owned shutdown.
  The app supplies confirmation, the change and any restart decision.
- Exercise both a plain app and one sharing a listener with internal RPC.
  Keep normal web startup and product configuration independent of macOS.

## Capabilities

### New Capabilities

None. The desktop role already includes a menu surface.

### Modified Capabilities

- `runtime-harness-boundary` gains a native Mac launcher for a selected web app.
- `app-runtime-realization` gains selection and admission of the stock menu model.

## Impact

Affects the runtime definition, process adapter, native harnesses, SDK, release
contents and consumer guide. Build the native host with the Mac toolchain at
packaging time. Importing SDK modules on another platform remains supported.
This change adds no external runtime dependency. Product installation, signing,
settings, connection decisions and additional menu commands remain downstream.
