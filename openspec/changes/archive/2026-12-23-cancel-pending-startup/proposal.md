## Why

An entrypoint owner can receive a shutdown request while a provider is opening a connection. Today the owner can only wait for startup to return a stop handle. A provider-specific workaround misses later mounts and makes each app responsible for the same race.

## What Changes

- Accept an optional startup signal at `startApp`. Keep `stop()` as the owner of a running process.
- Forward Effect’s native signal into `tryPromise` callbacks. Keep default acquisition masking and the provider’s explicit interruption policy.
- Wait for the original startup work and cleanup to settle. Expose a typed cancellation result that distinguishes clean cancellation from another observed failure without leaking either reason.
- Test owner isolation, cleanup order and failure precedence through the SDK and in an installed consumer.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `app-runtime-realization` defines how an entrypoint owner cancels startup and how a provider cooperates.
- `runtime-harness-boundary` defines what happens if cancellation reaches a pending native mount.

## Impact

The public change is confined to the terminal app and Effect helper types. The existing provisioning, binding and mounting owners keep their cleanup duties. No new process manager, transport protocol or timeout policy is needed.
