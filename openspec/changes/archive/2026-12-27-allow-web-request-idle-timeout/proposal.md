## Why

An admitted web request may need 16 seconds of quiet work. On Bun 1.5.0 the
stock listener closed the connection after about 12 seconds even with a
70-second application deadline. Extending every connection would also benefit
unrelated traffic and rejected callers.

## What Changes

- Add a required, request-bound idle setter to the web Effect context.
- Let the selected host supply a synchronous, isolated binding. Keep fallback
  responses and admission in the application.
- **BREAKING** Hand-built web contexts must supply the setter. Hosts that
  already call the one-argument route handler can keep doing so.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `app-runtime-realization` gains a finite transport allowance during a web handler.

## Impact

The existing web definition, adapter, execution runtime and Bun harness change.
The public SDK exposes their existing entries. No new provider, listener,
deployment setting or package is required.
