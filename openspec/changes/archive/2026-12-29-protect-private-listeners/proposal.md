## Why

An app refused three file requests through its procedures while its
separate document endpoint still returned 200 to an anonymous browser.
On the same listener a peer can lose permission while a reply is encoding,
before the application's expiry timer runs.

## What Changes

- Let an app check ordinary HTTP before discovery, handlers and misses,
  including on an HTTP-only listener. Keep upgrade admission separate.
- Allow explicit document suppression while retaining route checks.
- Check the exact Origin and Host from one public origin or, for direct
  loopback, the listener's own bound URL including its assigned port.
- Let a verified upgrade carry private evidence into connection setup.
  Let the app decide whether that peer can still receive an encoded reply.
- Bound input and encoded replies independently without changing the
  existing defaults for public servers.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` covers admission, publication, drain and
  delivery on the existing Elysia listener.

## Impact

HAB-270, HAB-269 and HAB-215 affect the Elysia descriptor, public API
socket declaration, private process handoff and SDK examples. Applications
supply source policy and time. Services authorize operations and retain
receipts. The existing router and browser protocol stay in place.
