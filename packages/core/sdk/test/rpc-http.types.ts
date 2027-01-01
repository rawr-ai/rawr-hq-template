import type { StartedProcess } from "@habitat-ai/sdk/app";
import {
  createElysiaHarness,
  createWebRpcHarness,
  type ElysiaRoutePayload,
  type WebRpcHarnessConfig,
} from "@habitat-ai/sdk/runtime/harnesses/elysia";
import type { ProviderBuildContext } from "@habitat-ai/sdk/runtime/providers";
import { requireResource } from "@habitat-ai/sdk/runtime/resources";
import { createRpcFetch, TelemetryRuntimeResource } from "@habitat-ai/sdk/telemetry";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { os, type RouterClient } from "@orpc/server";
import { expectTypeOf } from "vitest";

declare const build: ProviderBuildContext<undefined>;
const requirement = requireResource({
  resource: TelemetryRuntimeResource,
  reason: "Trace requests to the calendar",
});
const telemetry = build.resources.get(requirement);
const calendar = new URL("https://calendar.example");
const send = createRpcFetch(telemetry, { propagateTo: calendar.origin });
expectTypeOf(send).toEqualTypeOf<(url: string, init: RequestInit) => Promise<Response>>();
const fixed = new RPCLink({ origin: calendar.origin, url: "/rpc", fetch: send });
const router = { read: os.handler(() => "ready") };
const client = createORPCClient<RouterClient<typeof router>>(fixed);
expectTypeOf(client.read()).resolves.toEqualTypeOf<string>();

// oRPC still owns per-call routing. The adapter receives the resolved URL.
const origins = { east: "https://east.example", west: "https://west.example" };
type Route = { region: keyof typeof origins };
const local = new RPCLink<Route>({
  origin: ({ context }) => origins[context.region],
  url: "/rpc",
  fetch: createRpcFetch(telemetry),
});
const regional = createORPCClient<RouterClient<typeof router, Route>>(local);
const read = regional.read(undefined, {
  context: { region: "west" },
  signal: new AbortController().signal,
});
expectTypeOf(read).resolves.toEqualTypeOf<string>();
// @ts-expect-error The tracing adapter must not widen the link's routing choices.
regional.read(undefined, { context: { region: "unknown" } });

const listener = { id: "calendar", hostname: "127.0.0.1", port: 0 };
declare const web: WebRpcHarnessConfig["web"];
const shared = { ...listener, web, rpcBase: "/rpc" } as const;
createElysiaHarness(listener);
createWebRpcHarness(shared);
const httpTracing = { trustRemoteParent: true, instance: "internal" };
createElysiaHarness({ ...listener, httpTracing });
createWebRpcHarness({ ...shared, httpTracing: { trustRemoteParent: false } });
// @ts-expect-error The SDK binds tracing to the process internally.
createElysiaHarness(listener, () => () => Promise.resolve(new Response()));
// @ts-expect-error The web listener also keeps the process binding private.
createWebRpcHarness(shared, () => () => Promise.resolve(new Response()));
declare const payload: ElysiaRoutePayload;
declare const request: Request;
payload.handle(request);
// @ts-expect-error Only the selected listener can take over native extraction.
payload.handle(request, "listener");

declare const started: StartedProcess;
// @ts-expect-error Runtime observation is not the selected telemetry resource.
createRpcFetch(started.telemetry);
// @ts-expect-error Propagation requires an origin, not blanket permission.
createRpcFetch(telemetry, { propagateTo: true });
// @ts-expect-error A listener must explicitly decide whether to trust remote parents.
createElysiaHarness({ ...listener, httpTracing: {} });
// @ts-expect-error The shared listener also requires a boolean trust decision.
createWebRpcHarness({ ...shared, httpTracing: { trustRemoteParent: "false" } });
// @ts-expect-error A named telemetry instance is selected by string.
createElysiaHarness({ ...listener, httpTracing: { trustRemoteParent: false, instance: 1 } });
