## 1. Effect provisioning

- [x] 1.1 Pass the native signal to typed promise callbacks and verify synchronous and asynchronous authoring.
- [x] 1.2 Join readiness and disposal while preserving acquisition masking, registered releases and prior failures.

## 2. Startup ownership

- [x] 2.1 Add the terminal signal and typed cancellation outcome. Guard phase transitions and retain earlier failures.
- [x] 2.2 Join late mounts through the existing reverse stop sequence. Prove the startup signal expires on activation.

## 3. Qualification

- [x] 3.1 Test held I/O, partial cleanup, late failure and independent owners with explicit barriers.
- [x] 3.2 Verify the packed SDK’s types and lifecycle from an external consumer and document how to adopt it.
