import type { TelemetryResource } from "@habitat-ai/resource-telemetry";

import type { RpcSpans } from "./rpc-spans.js";

// The cold SDK entry must not load native tracing or retain a released provider.
const owners = new WeakMap<TelemetryResource, RpcSpans>();

export function bindRpcSpans(telemetry: TelemetryResource, spans: RpcSpans): () => void {
  owners.set(telemetry, spans);
  return () => owners.delete(telemetry);
}

function httpUrl(value: string): URL {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : undefined;
  if (
    !url ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password
  ) {
    throw new TypeError("RPC tracing requires an HTTP(S) URL without credentials.");
  }
  return url;
}

/**
 * Fetch callback for one native RPCLink. Pass a canonical URL.origin to allow
 * propagation to that peer. Omit it to keep the exchange local to each process.
 */
export function createRpcFetch(
  telemetry: TelemetryResource,
  options?: { readonly propagateTo?: string }
): (url: string, init: RequestInit) => Promise<Response> {
  let peer: string | undefined;
  if (options !== undefined && "propagateTo" in options) {
    peer = options.propagateTo;
    if (typeof peer !== "string" || httpUrl(peer).origin !== peer || peer.includes("*")) {
      throw new TypeError("propagateTo must be a single HTTP(S) origin.");
    }
  }
  return async (url, init) => {
    if (peer !== undefined && httpUrl(url).origin !== peer) {
      throw new TypeError("RPC destination does not match the selected origin.");
    }
    // The native link can inject its own parent before resolving the destination.
    const headers = new Headers(init.headers);
    headers.delete("traceparent");
    headers.delete("tracestate");
    headers.delete("baggage");
    const send = (parent?: string) => {
      if (peer !== undefined && parent !== undefined) headers.set("traceparent", parent);
      return fetch(url, { ...init, headers, redirect: "error" });
    };
    const owner = owners.get(telemetry);
    return owner ? owner.client(init.signal, send) : send();
  };
}

/** The listener owns admission and dispatch. Only the selected lease may adopt a parent. */
export function traceRpcRequest(
  telemetry: TelemetryResource,
  request: Request,
  trustRemoteParent: boolean,
  dispatch: () => Promise<Response>
): Promise<Response> {
  const owner = owners.get(telemetry);
  if (!owner) return dispatch();
  const parent = trustRemoteParent === true ? request.headers.get("traceparent") : null;
  return owner.server(parent, dispatch);
}
