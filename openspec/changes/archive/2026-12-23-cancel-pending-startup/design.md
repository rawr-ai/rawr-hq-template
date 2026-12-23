## Context

The owner needs to withdraw a startup request and know when its resources are safe to reuse. The lifetime starts before configuration and ends when the selected process activates. A running process already has a stop handle. An invocation inside that process has its own cancellation boundary.

## Goals / Non-Goals

Give the owner a joined outcome. Preserve the first observed failure and the lifetime of dependencies during cleanup. A provider owns partial values until it returns them. Each native host owns partial setup until it returns a handle. The platform cannot guarantee completion of external work that ignores interruption.

## Decisions

### One decision per startup

The terminal SDK accepts `signal` and exposes `isStartAppAbort`. Record which came first, the cancellation request or an observed startup failure, before unwinding the relevant scope. The same native failure and interrupt can appear together in either order after cleanup. A name or code supplied by another library cannot establish that Habitat cancelled the start.

### Let the native owner join

Use the managed runtime’s own disposal path to interrupt provisioning. Keep observing readiness to retain any additional failure from interrupted acquisition. Starting disposal synchronously from an acquisition callback can close an earlier dependency while the callback still uses it. Record intent immediately, initiate closure outside the active callback and check before taking further work. Preserve successful acquisition and finalizer registration under the default mask.

Each mount either fails under the native contract or hands back a handle. Close invocation admission synchronously when the signal fires. Take custody of any late handle, then join the same reverse stop and release sequence used for other startup failures. Commit at the synchronous activation boundary. A callback observing `process.started` can already use the process.

### Keep private failures private

Two native boundaries affect cleanup. A timeout race waits for its losing child but can discard the child's cause. Observe failure inside that child. An interruptible release can receive the build fiber's pending interrupt before running its first instruction. During cancellation, run the registered release in a child fiber and join it inside the same finalizer. This preserves the release policy, the single managed scope and dependency order.

A caller that won cancellation gets an AbortError with a boolean `additionalFailure`. A masked failure after cancellation, a dying interruption finalizer or a failed stop can all set that flag. No resource identity, signal reason, raw cause or telemetry history determines the result.

## Risks / Trade-offs

A held masked acquisition or native mount can delay rejection. A timeout that reports success early would allow the next process to reuse live state. Providers can opt into interruption and pass the Effect signal to their I/O. They must join any required partial cleanup in the interrupted Effect.

## Migration Plan

Existing starts require no changes. Owners can pass a signal when calling `startApp`, await its outcome and use the existing stop handle if activation won. Upgrade both Habitat packages and align direct Effect pins before adopting the new callback.
