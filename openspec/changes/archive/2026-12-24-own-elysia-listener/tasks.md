## 1. Reproduce the two ownership failures

- [x] 1.1 Run the installed HTTP harness through repeated starts and stops with an unrelated process callback present. Record the listener counts and port state.
- [x] 1.2 Compare both eligible peers with an independent contender and with same-process Bun hot reload. Check the incumbent response after each attempt.

## 2. Own the mounted listener

- [x] 2.1 Extend the SDK process fixture to exercise repeated mounts, a competing process, failure cleanup, exclusive rebind and preservation of unrelated callbacks. Run it against the prior host.
- [x] 2.2 Serve the compiled Elysia routes through one exclusive Bun listener. Share its graceful stop between rollback and normal shutdown.
- [x] 2.3 Update the exact optional peer, lockfile, installed fixture, runtime ownership references and author upgrade guidance together.

## 3. Verify the author contract

- [x] 3.1 Exercise native routing, failure, abort, telemetry, drain ordering and restart. Verify no retained callbacks or listeners.
- [x] 3.2 Exercise the packed SDK with and without the optional peer. Compare a real HTTP application before upgrade, after upgrade and after rollback.
- [x] 3.3 Validate the specification and run the workspace check. Document the evidence and any remaining release checks in HAB-182.
