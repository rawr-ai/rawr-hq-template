## Context

[HAB-263](https://linear.app/mateic/issue/HAB-263) follows one HTTP request between two selected processes. The native link chooses its propagation header before Fetch resolves the origin. Native oRPC also reads the header when choosing a parent on the receiving side. A map can count a request whose operation is a sibling of its server span.

## Goals and scope

Keep the native link, router, request and service clients. Application code chooses trust once per link and listener. The operator chooses export destinations and stable process identities. Qualify unary calls through the Bun Elysia host. Browser export, WebSockets, response stream consumption, retries, custom transports and shared collector operations remain separate concerns.

## Decisions

1. Use the link's Fetch option. Check a pinned HTTP(S) origin against the resolved URL on every send and refuse redirects. Replace earlier W3C fields on a fresh header view. Propagate only the outgoing CLIENT parent to the selected peer. A link without a peer sends no trace context. A global Undici hook also observed unrelated Fetch calls and could append a second parent alongside oRPC's header.
2. Enter one SERVER span after admission around the listener's RPC dispatch. A fresh root is appropriate unless this listener explicitly trusts its peers. Process every candidate payload under the same decision. Hide the carrier in the native handler's separate standard header view before its own extraction. Admission and application code keep their original Fetch request. Disabling extraction globally detached an independent route.
3. Let the SDK connect the process resource at mount. The provider can recognize its own acquired value and revoke the association at release. The harness imports no telemetry SDK and never registers a tracer. A global check alone would attribute a degraded second process to the first.
4. Observe HTTP outcomes at the response boundary. The client records 4xx and 5xx errors. The server records 5xx errors. A declared 403 remains visible in the operation and its client. In a trial the stock Elysia telemetry plugin reported a 500 response as 200. Emit fixed technical names and keep arbitrary input, addresses and headers out of new spans.

## Risks and limits

- A link to a dynamic origin can change after construction. Exercise mismatch and redirect with a second loopback endpoint and count arrivals.
- Other instrumentation can write headers below Fetch. Let one owner instrument each exchange. Verify omission separately from selecting local-only handling.
- An accepted trace parent can influence sampling. Explicit trust belongs to a deployment with controlled ingress. The parent supplies no caller identity or grant.
- A matched pair does not prove the service ran under its server span. Check stored IDs from the actual send through the operation, including absence controls. Keep storage outside the ordinary test graph.
- The resource association covers HTTP spans and propagation. A retained link can still run native oRPC operations under the host's current instrumentation. A disconnected client retains the abort result even when the receiver constructs a 500.

## Adoption

Upgrade the SDK, keep the existing process resource and choose tracing at each HTTP boundary. Removing the option restores native behavior, including native propagation. To stop carrying context, keep the local policy selected. No database or service registration changes are required.
