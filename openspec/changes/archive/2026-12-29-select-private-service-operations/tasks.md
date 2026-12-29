## 1. Service boundary

- [x] 1.1 Document how private operation sets, complete services and invocation bindings fit together.
- [x] 1.2 Add the immutable service@9 policy and prove good and bad selections with the native runner.
- [x] 1.3 Register the policy in the SDK pack and verify the generated CLI and SDK selections agree.

## 2. Author and consumer proof

- [x] 2.1 Update the service generator, installed policy examples and upgrade guidance.
- [x] 2.2 Prove direct and restricted calls from a clean package consumer, including typed errors, private exports and unintended operations.
- [x] 2.3 Prove resource isolation, binding identity, invocation lifetime, cancellation and shutdown.
- [x] 2.4 Run the ordinary repository and installed checks and rehearse two distinct downstream cases against the candidate.

## 3. Release and adoption

- [x] 3.1 Publish the matching CLI and SDK and verify the registry pair and installed files.
- [x] 3.2 Adopt the pair and service@9 in the three Habitat services and run their checks.
- [x] 3.3 Confirm Jobs and Editions against the published pair and record any application-owned limits.
