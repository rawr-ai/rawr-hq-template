## ADDED Requirements

### Requirement: The entrypoint owner can cancel pending startup

`startApp` MUST accept an optional `AbortSignal` for one startup. Cancellation before activation MUST settle the work and cleanup owned by that startup before rejecting. The owner MUST be able to identify Habitat cancellation using `isStartAppAbort`. Cancellation MUST NOT expose the signal reason or other raw failures. The result MUST indicate whether a separate failure was observed. An earlier startup failure MUST remain primary by identity even if the owner cancels during rollback.

`tryPromise` callbacks MUST receive the native Effect interruption signal while retaining synchronous success and typed error mapping. The caller’s startup signal MUST NOT bypass the acquisition mask, reach unrelated owners or become the provider’s I/O signal.

#### Scenario: An owner has already cancelled

- **WHEN** an owner starts a valid entrypoint with an already aborted signal
- **THEN** startup rejects as cancelled without acquisition or mounting

#### Scenario: An explicitly interruptible read is pending

- **WHEN** an owner cancels while an interruptible provider awaits I/O using the supplied signal
- **THEN** the read sees interruption and the provider's interruption finalizer can finish using its dependencies
- **AND** the runtime then releases the acquired prefix exactly once in reverse order
- **AND** the owner receives cancellation only after those actions settle

#### Scenario: A masked acquisition requests cancellation

- **WHEN** the provider requests cancellation while acquiring a value under the default mask
- **THEN** dependencies remain available until successful registration and reverse release
- **AND** no later provider begins and no native host mounts

#### Scenario: A separate failure follows cancellation

- **WHEN** a provider reports a failure after cancellation or an interruption finalizer or release fails during cancellation
- **THEN** cancellation reports `additionalFailure` without disclosing private values
- **AND** remaining releases still run even when observation fails

#### Scenario: A failure started rollback first

- **WHEN** startup has failed and the owner aborts while a registered release is pending
- **THEN** rejection preserves that original failure after cleanup even if it is named AbortError

#### Scenario: The cancelled read has an acquisition timeout

- **WHEN** the owner cancels before the timeout and the read's interruption finalizer dies
- **THEN** cancellation reports an additional failure after that finalizer settles
- **AND** an earlier provider's explicitly interruptible release still executes before its dependencies are released
