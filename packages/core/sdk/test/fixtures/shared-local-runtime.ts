import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { defineServerLocalPlugin } from "@habitat-ai/sdk/plugins/server/local";
import { defineServerMcpPlugin, mcpHttpCaller } from "@habitat-ai/sdk/plugins/server/mcp";
import type { HarnessDescriptor } from "@habitat-ai/sdk/runtime/harnesses";
import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";
import { createMcpHarness } from "@habitat-ai/sdk/runtime/harnesses/mcp";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource, requireResource } from "@habitat-ai/sdk/runtime/resources";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  PubSub,
  Schema,
  Stream,
} from "effect";
import { McpClient, McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { FetchHttpClient } from "effect/http";

class Caller extends Context.Service<Caller, { readonly actor: "fixture" }>()(
  "fixture/shared-local/Caller"
) {}

const httpCaller = mcpHttpCaller(Caller);
const token = "shared-local-fixture";
const protocol = McpProtocol.v2026_07_28;
const parameters = Schema.Struct({ mode: Schema.Literals(["cancel", "drain"]) });
const output = Schema.Struct({ wake: Schema.String });
const toolkit = Toolkit.make(
  Tool.make("wait_for_wake", { parameters, success: output, dependencies: [Caller] })
);

type Borrower = "local" | "cancel" | "drain";
type Host = "local" | "mcp";
type Feed = PubSub.PubSub<string>;

function run(localFirst: boolean) {
  return Effect.gen(function* () {
    const events: string[] = [];
    const mounted: Host[] = [];
    const stopping: Host[] = [];
    const borrowers = new Set<Borrower>();
    const feeds: Feed[] = [];
    const listening = Promise.withResolvers<URL>();
    const mcpStopping = Promise.withResolvers<void>();
    const localFirstPass = yield* Deferred.make<void>();
    const localWakePass = yield* Deferred.make<void>();
    const localReleased = yield* Deferred.make<void>();
    const cancelWaiting = yield* Deferred.make<void>();
    const cancelReleased = yield* Deferred.make<void>();
    const drainWaiting = yield* Deferred.make<void>();
    const drainSawFirstWake = yield* Deferred.make<void>();

    const resource = defineRuntimeResource<"shared-local.feed", Feed>({
      id: "shared-local.feed",
      title: "Shared wake feed",
      purpose: "Share wake notifications across local and MCP subscribers",
    });
    const requirement = requireResource({ resource, reason: "Borrow the wake feed" });
    const provider = defineRuntimeProvider({
      id: "shared-local.feed-provider",
      title: "Shared wake feed provider",
      provides: resource,
      requires: [],
      build: () =>
        providerFx.acquireRelease({
          acquire: Effect.gen(function* () {
            const feed = yield* PubSub.unbounded<string>();
            feeds.push(feed);
            events.push("provider:acquired");
            return feed;
          }),
          release: (feed) =>
            Effect.gen(function* () {
              assert.equal(borrowers.size, 0);
              assert(!PubSub.isShutdownUnsafe(feed));
              yield* PubSub.shutdown(feed);
              events.push("provider:released");
            }),
        }),
    });

    function borrow(feed: Feed, name: Borrower, released?: Deferred.Deferred<void>) {
      return Effect.gen(function* () {
        assert(!PubSub.isShutdownUnsafe(feed));
        assert(!borrowers.has(name));
        // Register first so the sequential scope closes the PubSub subscription before this marker.
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            assert(!PubSub.isShutdownUnsafe(feed));
            assert(borrowers.delete(name));
            events.push(`${name}:released`);
            if (released) yield* Deferred.succeed(released, undefined);
          })
        );
        const subscription = yield* PubSub.subscribe(feed);
        borrowers.add(name);
        events.push(`${name}:subscribed`);
        return subscription;
      }).pipe(Effect.uninterruptible);
    }

    const passes = [localFirstPass, localWakePass];
    let passCount = 0;
    const stderr: boolean[] = [];
    const local = defineServerLocalPlugin({
      capability: "shared-wake",
      services: {},
      resourceRequirements: [requirement],
      subscribe: ({ resources }) =>
        Effect.gen(function* () {
          stderr.push(yield* Logger.LogToStderr);
          const subscription = yield* borrow(resources.get(requirement), "local", localReleased);
          return yield* Stream.fromSubscription(subscription).pipe(
            Stream.toQueue({ capacity: 1, strategy: "sliding" })
          );
        }),
      run: () =>
        Effect.gen(function* () {
          stderr.push(yield* Logger.LogToStderr);
          const pass = passes[passCount++];
          assert(pass, "The local handler ran after its last wake");
          yield* Deferred.succeed(pass, undefined);
        }),
    });
    const mcp = defineServerMcpPlugin({
      capability: "shared-wake",
      services: {},
      resourceRequirements: [requirement],
      register({ resources }) {
        const feed = resources.get(requirement);
        const handlers = toolkit.toLayer({
          wait_for_wake: ({ mode }) =>
            Effect.scoped(
              Effect.gen(function* () {
                assert.equal((yield* Caller).actor, "fixture");
                const cancel = mode === "cancel";
                const subscription = yield* borrow(feed, mode, cancel ? cancelReleased : undefined);
                yield* Deferred.succeed(cancel ? cancelWaiting : drainWaiting, undefined);
                if (!cancel) {
                  assert.equal(yield* PubSub.take(subscription), "first-wake");
                  yield* Deferred.succeed(drainSawFirstWake, undefined);
                }
                const wake = yield* PubSub.take(subscription);
                events.push(`tool:received:${wake}`);
                return { wake };
              }).pipe(
                Effect.timeout("4 seconds"),
                Effect.orDie,
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    events.push(`tool:${mode}:interrupted`);
                  })
                )
              )
            ),
        });
        return McpServer.toolkit(toolkit).pipe(
          Layer.provide(httpCaller.middleware.layer),
          Layer.provide(handlers)
        );
      },
    });

    function trace<T>(host: Host, descriptor: HarnessDescriptor<T>): HarnessDescriptor<T> {
      return {
        ...descriptor,
        async mount(input) {
          const handle = await descriptor.mount(input);
          mounted.push(host);
          return {
            ...handle,
            stop() {
              stopping.push(host);
              const pending = handle.stop();
              if (host === "mcp") mcpStopping.resolve();
              return pending;
            },
          };
        },
      };
    }

    const localHarness = trace(
      "local",
      createLocalHarness({ id: localFirst ? "first-local" : "second-local" })
    );
    const mcpHarness = trace(
      "mcp",
      createMcpHarness({
        id: localFirst ? "second-mcp" : "first-mcp",
        name: "shared-local",
        version: "1",
        protocols: [protocol],
        transport: {
          kind: "http",
          hostname: "127.0.0.1",
          port: 0,
          path: "/mcp",
          admit: httpCaller.admit((request, signal) => {
            signal.throwIfAborted();
            return request.headers.get("authorization") === token
              ? Caller.context({ actor: "fixture" })
              : new Response(null, { status: 401 });
          }),
          onListening: listening.resolve,
        },
      })
    );
    const app = defineApp({ id: "shared-local.fixture", plugins: [local, mcp] });
    const { server } = defineProcessCatalog({ server: { id: "server", roles: ["server"] } });
    const profile = defineRuntimeProfile({
      id: "shared-local",
      harnesses: [localHarness.id, mcpHarness.id].sort(),
      providers: [providerSelection({ provider })],
    });
    const entrypoint = defineEntrypoint({
      id: "shared-local",
      app,
      process: server,
      profile,
      identity: {
        app: app.id,
        process: server.id,
        entrypoint: "shared-local",
        deployment: "fixture",
        source: "shared-local-runtime",
      },
    });
    const started = yield* Effect.acquireRelease(
      Effect.promise(() =>
        startApp(entrypoint, {
          sources: { appRoot: tmpdir() },
          integrations: [
            { surface: "server/local", harness: localHarness },
            { surface: "server/mcp", harness: mcpHarness },
          ],
          finalization: { policy: "waitForNativeStop", deadlineMs: 4_000 },
        })
      ),
      (runtime) => Effect.promise(() => runtime.stop())
    );
    assert.deepEqual(mounted, localFirst ? ["local", "mcp"] : ["mcp", "local"]);
    assert.equal(feeds.length, 1);
    const [feed] = feeds;
    assert(feed);
    yield* Deferred.await(localFirstPass);

    const url = yield* Effect.promise(() => listening.promise);
    assert.equal(url.hostname, "127.0.0.1");
    const denied = yield* Effect.promise(() => fetch(url, { method: "POST" }));
    assert.equal(denied.status, 401);
    const transport = yield* McpClient.http({
      url: url.href,
      protocol,
      headers: { authorization: token },
    });
    const client = yield* McpClient.make({ name: "shared-local-client", version: "1" }).pipe(
      Effect.provideService(McpClient.Transport, transport)
    );
    const discovered = yield* client.listTools();
    assert.deepEqual(
      discovered.map(({ name }) => name),
      ["wait_for_wake"]
    );
    const [tool] = discovered;
    assert(tool);
    const call = (mode: typeof parameters.Type.mode) =>
      client.callTool({ tool, arguments: { mode }, schema: output });

    const canceled = yield* Effect.forkScoped(call("cancel"));
    yield* Deferred.await(cancelWaiting);
    yield* Fiber.interrupt(canceled);
    assert(Exit.hasInterrupts(yield* Fiber.await(canceled)));
    yield* Deferred.await(cancelReleased);
    assert.deepEqual([...borrowers], ["local"]);
    assert.deepEqual(events.slice(-2), ["tool:cancel:interrupted", "cancel:released"]);

    const pending = yield* Effect.forkScoped(call("drain"));
    yield* Deferred.await(drainWaiting);
    assert.deepEqual([...borrowers], ["local", "drain"]);
    assert(yield* PubSub.publish(feed, "first-wake"));
    yield* Deferred.await(localWakePass);
    yield* Deferred.await(drainSawFirstWake);

    const stop = started.stop();
    yield* Deferred.await(localReleased);
    yield* Effect.promise(() => mcpStopping.promise);
    assert.equal(started.finalization().state, "draining");
    assert.deepEqual(stopping, localFirst ? ["mcp"] : ["local", "mcp"]);
    assert.deepEqual([...borrowers], ["drain"]);
    assert(!PubSub.isShutdownUnsafe(feed));
    assert(yield* PubSub.publish(feed, "final-wake"));
    assert.deepEqual(yield* Fiber.join(pending), { wake: "final-wake" });
    yield* Effect.promise(() => stop);
    assert.deepEqual(stopping, [...mounted].reverse());
    assert.equal(passCount, 2);
    assert.deepEqual(stderr, [true, true, true], "MCP owns stdout across the selected lifetime");
    assert(PubSub.isShutdownUnsafe(feed));
    assert.deepEqual(events, [
      "provider:acquired",
      "local:subscribed",
      "cancel:subscribed",
      "tool:cancel:interrupted",
      "cancel:released",
      "drain:subscribed",
      "local:released",
      "tool:received:final-wake",
      "drain:released",
      "provider:released",
    ]);
  }).pipe(Effect.scoped, Effect.timeout("8 seconds"), Effect.provide(FetchHttpClient.layer));
}

await Effect.runPromise(run(true));
await Effect.runPromise(run(false));
console.log("shared local fixture complete");
