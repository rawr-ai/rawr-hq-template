import { expect, test } from "bun:test";
import { attachHttp, type HttpHandlerTransport } from "../mcp/http-handler";

type Route = Parameters<HttpHandlerTransport["attach"]>[0];
const url = "https://host.example/mcp";
const admit = () => true as const;

// Supply precise Web stream behavior at the native dispatch boundary. The
// mounted catalogue tests exercise the real Effect router and service calls.
function attach(dispatch: (request: Request) => Promise<Response>) {
  const route = Promise.withResolvers<Route>();
  const detach = attachHttp(
    {
      kind: "http-handler",
      path: "/mcp",
      attach(binding) {
        route.resolve(binding);
        return () => {};
      },
    },
    dispatch,
    new AbortController()
  );
  return { route: route.promise, detach };
}

function heldBody() {
  const cancelling = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  let pulls = 0;
  let cancellations = 0;
  const source = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls++;
        if (pulls === 1) controller.enqueue(Uint8Array.of(42));
        else reading.resolve();
      },
      async cancel() {
        cancellations++;
        cancelling.resolve();
        await release.promise;
      },
    },
    { highWaterMark: 0 }
  );
  return {
    source,
    release,
    cancelling,
    reading,
    counts: () => [pulls, cancellations],
  };
}

test("progress follows reader demand and the initiating cancel joins native cleanup", async () => {
  const body = heldBody();
  const dispatched = Promise.withResolvers<AbortSignal>();
  const { route, detach } = attach(async (request) => {
    dispatched.resolve(request.signal);
    return new Response(body.source, { headers: { "mcp-session-id": "test" } });
  });
  try {
    const { handle } = await route;
    const response = await handle(new Request(url), { admit });
    expect(response.headers.get("mcp-session-id")).toBe("test");
    const reader = response.body!.getReader();
    expect(body.counts()).toEqual([0, 0]);
    expect((await reader.read()).value).toEqual(Uint8Array.of(42));
    expect(body.counts()).toEqual([1, 0]);
    const pending = reader.read();
    await body.reading.promise;
    let released = false;
    const cancel = reader.cancel().then(() => {
      released = true;
    });
    await body.cancelling.promise;
    // A pending read alone is insufficient evidence that a slot is free.
    expect((await pending).done).toBe(true);
    expect((await dispatched.promise).aborted).toBe(true);
    expect(released).toBe(false);
    body.release.resolve();
    await cancel;
    expect(released).toBe(true);
    expect(body.counts()).toEqual([2, 1]);
  } finally {
    body.release.resolve();
    await detach();
  }
});

test("stop reaches an unread locked body and waits for cancellation without another pull", async () => {
  const body = heldBody();
  const { route, detach } = attach(async () => new Response(body.source));
  const { handle } = await route;
  const response = await handle(new Request(url), { admit });
  const reader = response.body!.getReader();
  const closed = reader.closed.then(
    () => "closed",
    () => "aborted"
  );
  let stopped = false;
  const stopping = detach().then(() => {
    stopped = true;
  });
  try {
    await body.cancelling.promise;
    expect((await handle(new Request(url), { admit })).status).toBe(503);
    expect(body.counts()).toEqual([0, 1]);
    expect(stopped).toBe(false);
  } finally {
    body.release.resolve();
    await stopping;
  }
  expect(await closed).toBe("aborted");
  expect(body.source.locked).toBe(false);
});

test("a body error aborts live work even when the peer and listener stay connected", async () => {
  const failure = new Error("response stream failed");
  const request = new Request(url);
  const host = new AbortController();
  const live = Promise.withResolvers<AbortSignal>();
  const { route, detach } = attach(
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(failure);
          },
        })
      )
  );
  try {
    const { handle } = await route;
    const response = await handle(request, {
      signal: host.signal,
      admit(_, signal) {
        live.resolve(signal);
        return true;
      },
    });
    await expect(response.body!.getReader().read()).rejects.toBe(failure);
    expect((await live.promise).aborted).toBe(true);
    expect(request.signal.aborted).toBe(false);
    expect(host.signal.aborted).toBe(false);
  } finally {
    await detach();
  }
});

test("an independent host deadline cancels a late response before dispatch settles", async () => {
  const body = heldBody();
  const sent = Promise.withResolvers<AbortSignal>();
  const reply = Promise.withResolvers<Response>();
  const { route, detach } = attach((request) => {
    sent.resolve(request.signal);
    return reply.promise;
  });
  const { handle } = await route;
  const host = new AbortController();
  const failure = new Error("deadline");
  try {
    let settled = false;
    const outgoing = handle(new Request(url), { admit, signal: host.signal }).finally(() => {
      settled = true;
    });
    const signal = await sent.promise;
    host.abort(failure);
    expect(signal.aborted).toBe(true);
    reply.resolve(new Response(body.source));
    await body.cancelling.promise;
    expect(settled).toBe(false);
    body.release.resolve();
    await expect(outgoing).rejects.toBe(failure);
    expect(body.counts()).toEqual([0, 1]);
  } finally {
    reply.resolve(new Response());
    body.release.resolve();
    await detach();
  }
});

test("stop during the handoff of a refusal joins the unused body before stop completes", async () => {
  const body = heldBody();
  const decision = Promise.withResolvers<Response>();
  const { route, detach } = attach(() => {
    throw new Error("Refusal reached the router.");
  });
  const { handle } = await route;
  const result = handle(new Request(url), { admit: () => decision.promise });
  decision.resolve(new Response(body.source, { status: 401 }));
  // Run after the admission decision, before the host receives it.
  let stopped = false;
  const stopping = Promise.resolve()
    .then(detach)
    .then(() => {
      stopped = true;
    });
  try {
    await Promise.race([body.cancelling.promise, result]);
    expect(body.counts()).toEqual([0, 1]);
    expect(stopped).toBe(false);
  } finally {
    body.release.resolve();
    await stopping;
  }
  expect((await result).status).toBe(503);
});
