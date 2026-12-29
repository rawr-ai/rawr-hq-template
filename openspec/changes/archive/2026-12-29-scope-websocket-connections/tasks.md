## 1. Define and select the lifetime

- [x] 1.1 Infer the binding from an optional scoped open Effect. Test plain sockets, typed results and invalid usage.
- [x] 1.2 Carry the selection through the existing runtime projection and document admission, connection and call responsibilities.

## 2. Open, use and drain the peer

- [x] 2.1 Acquire after native open. Test failed upgrades, held acquisition, cancellation, excess calls and failure isolation.
- [x] 2.2 Withdraw one idle peer. Deliver its late close after replacement and verify its same-caller sibling still works.
- [x] 2.3 Hold a computed reply during encoding. Count native sends in both orders of withdrawal and enqueue, including backpressure. Recover the result by ID on a sibling without replay.
- [x] 2.4 Join late acquisition, call cleanup and scoped watcher interruption. Hold native cleanup through a missed deadline and verify one release before provider disposal.

## 3. Verify the consumer contract

- [x] 3.1 Run the SDK fixture and installed TypeScript checks against the public socket declaration.
- [x] 3.2 Validate the specification and run the repository checks for the integrated change.
