import { expect, test } from "bun:test";
import { context, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { InMemoryLogRecordExporter } from "@opentelemetry/sdk-logs";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { Effect } from "effect";

import { acquireEnabledOpenTelemetryNode } from "../enabled";
import { makeDisabledOpenTelemetryNodeResource } from "../index";
import { createRpcFetch, traceRpcRequest } from "../rpc-http";

const processIdentity = {
  serviceName: "rpc-test",
  processInstanceId: "one",
  processRole: "server",
};
const destination = { url: "https://unused.invalid", headers: {}, timeoutMilliseconds: 500 };
const settings = {
  enabled: true,
  processIdentity,
  defaultAttributes: {},
  exportedAttributePaths: ["http.response.status_code", "url.full", "exception.message"],
  constructionCleanupTimeoutMilliseconds: 500,
} as const;
const config = { ...settings, traces: destination, exportedNames: ["rpc.client", "rpc.server"] };
const disabled = makeDisabledOpenTelemetryNodeResource({ enabled: false, processIdentity });
const inherited = {
  Traceparent: "00-11111111111111111111111111111111-2222222222222222-01",
  Tracestate: "probe=private-state",
  Baggage: "probe=private-baggage",
  Authorization: "private-auth",
};
const deadline = () => ({ deadlineMonotonicMilliseconds: performance.now() + 2_000 });

async function acquire(traces = new InMemorySpanExporter()) {
  const lease = await acquireEnabledOpenTelemetryNode(config, () => ({ traces }));
  expect(lease.telemetry.availability).toBe("available");
  return {
    telemetry: lease.telemetry,
    release: () => Effect.runPromise(lease.release(deadline())),
    async spans() {
      const result = await Effect.runPromise(lease.telemetry.flush(deadline()));
      expect(result.outcome).toBe("flushed");
      return traces.getFinishedSpans();
    },
  };
}

test("one HTTP pair per exchange retains the native response and only the chosen parent", async () => {
  const lease = await acquire();
  const received: Request[] = [];
  const active: (string | undefined)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      received.push(request);
      const path = new URL(request.url).pathname;
      return traceRpcRequest(lease.telemetry, request, path !== "/ignore", async () => {
        const body = await request.text();
        active.push(trace.getActiveSpan()?.spanContext().spanId);
        return new Response(body, {
          status: path === "/deny" ? 403 : path === "/fault" ? 500 : 200,
        });
      });
    },
  });
  try {
    const origin = server.url.origin;
    const send = createRpcFetch(lease.telemetry, { propagateTo: origin });
    const local = createRpcFetch(lease.telemetry);
    const headers = new Headers(inherited);
    const init = { method: "POST", headers, body: "private-body" };
    const ambient = propagation.setBaggage(
      context.active(),
      propagation.createBaggage({
        probe: { value: "private-ambient" },
      })
    );
    const cases = ["/private-path", "/deny", "/fault", "/ignore", "/local"];
    await context.with(ambient, async () => {
      for (const path of cases) {
        const response = await (path === "/local" ? local : send)(
          origin + path + "?private-query",
          init
        );
        expect(await response.text()).toBe("private-body");
        expect(response.status).toBe(path === "/deny" ? 403 : path === "/fault" ? 500 : 200);
      }
    });
    expect([...headers]).toEqual([...new Headers(inherited)]);
    const spans = await lease.spans();
    const clients = spans.filter((s) => s.kind === SpanKind.CLIENT);
    const servers = spans.filter((s) => s.kind === SpanKind.SERVER);
    expect(clients).toHaveLength(5);
    expect(servers).toHaveLength(5);
    expect(JSON.stringify(spans)).not.toContain("private-");
    for (const [index, path] of cases.entries()) {
      const wire = received[index].headers;
      const client = clients[index];
      const receiver = servers[index];
      expect(client.name).toBe("rpc.client");
      expect(receiver.name).toBe("rpc.server");
      expect(active[index]).toBe(receiver.spanContext().spanId);
      expect(wire.get("authorization")).toBe("private-auth");
      expect(wire.has("tracestate")).toBe(false);
      expect(wire.has("baggage")).toBe(false);
      const { traceId, spanId } = client.spanContext();
      expect(wire.get("traceparent")).toBe(path === "/local" ? null : `00-${traceId}-${spanId}-01`);
      if (path === "/local" || path === "/ignore") {
        expect(receiver.parentSpanContext).toBeUndefined();
        expect(receiver.spanContext().traceId).not.toBe(traceId);
      } else {
        expect(receiver.parentSpanContext?.isRemote).toBe(true);
        expect(receiver.parentSpanContext?.spanId).toBe(spanId);
        expect(receiver.spanContext().traceId).toBe(traceId);
      }
      const status = path === "/deny" ? 403 : path === "/fault" ? 500 : 200;
      expect(client.attributes["http.response.status_code"]).toBe(status);
      expect(receiver.attributes["http.response.status_code"]).toBe(status);
      expect(client.status.code).toBe(status >= 400 ? SpanStatusCode.ERROR : SpanStatusCode.UNSET);
      expect(receiver.status.code).toBe(
        status >= 500 ? SpanStatusCode.ERROR : SpanStatusCode.UNSET
      );
    }
  } finally {
    await server.stop(true);
    await lease.release();
  }
});

test("pinned destinations reject invalid declarations, later mismatches and redirects before a second hop", async () => {
  expect(() =>
    Reflect.apply(createRpcFetch, undefined, [disabled, { propagateTo: undefined }])
  ).toThrow(TypeError);
  for (const peer of [
    "*",
    "https://*.invalid",
    "ftp://host",
    "https://user@host",
    "https://host/path",
    "https://host?query",
    "https://host#hash",
  ]) {
    expect(() => createRpcFetch(disabled, { propagateTo: peer })).toThrow(TypeError);
  }
  const lease = await acquire();
  let arrivals = 0;
  const other = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      arrivals++;
      return new Response();
    },
  });
  let first = 0;
  const peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      first++;
      return Response.redirect(other.url.href, 307);
    },
  });
  try {
    const options = { propagateTo: peer.url.origin };
    const send = createRpcFetch(lease.telemetry, options);
    options.propagateTo = other.url.origin;
    await expect(send(other.url.href, {})).rejects.toThrow("selected origin");
    await expect(send(peer.url.href, { redirect: "follow" })).rejects.toThrow();
    expect(first).toBe(1);
    expect(arrivals).toBe(0);
    const spans = await lease.spans();
    expect(spans.map((s) => [s.kind, s.status.code])).toEqual([
      [SpanKind.CLIENT, SpanStatusCode.ERROR],
    ]);
  } finally {
    await peer.stop(true);
    await other.stop(true);
    await lease.release();
  }
});

test("only the exact active trace resource participates, even during stalled release and replacement", async () => {
  const arrivals: (string | null)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      arrivals.push(req.headers.get("traceparent"));
      return new Response(null, { status: 204 });
    },
  });
  const peer = { propagateTo: server.url.origin };
  const request = new Request(server.url.href, { headers: inherited });
  const logs = await acquireEnabledOpenTelemetryNode({ ...settings, logs: destination }, () => ({
    logs: new InMemoryLogRecordExporter(),
  }));
  const old = new InMemorySpanExporter();
  const drain = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  old.shutdown = async () => {
    closing.resolve();
    await drain.promise;
  };
  try {
    expect(logs.telemetry.availability).toBe("available");
    const logSend = createRpcFetch(logs.telemetry, peer);
    await logSend(server.url.href, { headers: inherited });
    await traceRpcRequest(logs.telemetry, request, true, async () => {
      expect(trace.getActiveSpan()).toBeUndefined();
      return new Response();
    });
    await Effect.runPromise(logs.release(deadline()));
    const lease = await acquire(old);
    const retained = createRpcFetch(lease.telemetry, peer);
    const degraded = await acquireEnabledOpenTelemetryNode(config);
    try {
      expect(degraded.telemetry.availability).toBe("degraded");
      for (const value of [disabled, degraded.telemetry, { ...lease.telemetry }]) {
        await createRpcFetch(value, peer)(server.url.href, { headers: inherited });
        await traceRpcRequest(value, request, true, async () => {
          expect(trace.getActiveSpan()).toBeUndefined();
          return new Response();
        });
      }
      await retained(server.url.href, { headers: inherited });
      expect(await lease.spans()).toHaveLength(1);
      expect(arrivals.slice(0, 4)).toEqual([null, null, null, null]);
      expect(arrivals[4]).toMatch(/^00-/);
    } finally {
      await Effect.runPromise(degraded.release(deadline()));
      const releasing = lease.release();
      await closing.promise;
      try {
        await retained(server.url.href, { headers: inherited });
        const replacement = await acquire();
        try {
          drain.resolve();
          await releasing;
          await retained(server.url.href, { headers: inherited });
          await traceRpcRequest(lease.telemetry, request, true, async () => new Response());
          await createRpcFetch(replacement.telemetry, peer)(server.url.href, {
            headers: inherited,
          });
          expect(arrivals.slice(5, 7)).toEqual([null, null]);
          expect(arrivals[7]).toMatch(/^00-/);
          expect(await replacement.spans()).toHaveLength(1);
        } finally {
          await replacement.release();
        }
      } finally {
        drain.resolve();
        await releasing;
      }
    }
  } finally {
    drain.resolve();
    await Effect.runPromise(logs.release(deadline()));
    await server.stop(true);
  }
});

test("an admitted abort preserves the caller outcome and a dispatch fault stays a fault", async () => {
  const lease = await acquire();
  const admitted = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      admitted.resolve();
      await done.promise;
      return new Response();
    },
  });
  try {
    const controller = new AbortController();
    const pending = createRpcFetch(lease.telemetry)(server.url.href, { signal: controller.signal });
    await admitted.promise;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const fault = new Error("private-fault");
    const req = new Request(server.url.href, { headers: inherited });
    await expect(
      traceRpcRequest(lease.telemetry, req, true, async () => {
        expect(propagation.getActiveBaggage()).toBeUndefined();
        expect(trace.getActiveSpan()?.spanContext().traceState).toBeUndefined();
        throw fault;
      })
    ).rejects.toBe(fault);
    const spans = await lease.spans();
    expect(spans.map((s) => s.status.code)).toEqual([SpanStatusCode.UNSET, SpanStatusCode.ERROR]);
    expect(JSON.stringify(spans)).not.toContain("private-");
  } finally {
    done.resolve();
    await server.stop(true);
    await lease.release();
  }
});
