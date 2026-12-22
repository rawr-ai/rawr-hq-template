// Synthetic applications. Exercise one process resource and its native shutdown path.
import assert from "node:assert/strict";
import {
  Cause,
  Command,
  createOclifCommand,
  createRouterClient,
  defineAgentToolPlugin,
  defineApp,
  defineCliTopicPlugin,
  defineEntrypoint,
  defineOpenTelemetryNodeRuntimeProvider,
  defineProcessCatalog,
  defineRuntimeProfile,
  defineService,
  defineTool,
  Effect,
  Exit,
  implement,
  providerSelection,
  requireResource,
  sealService,
  startApp,
  TelemetryRuntimeResource,
  toolSchema,
  trace,
  useService,
} from "./installed.mjs";
import { paths, qualify } from "./procedure.mjs";

const [scenario, sink, endpoint] = process.argv.slice(2);
assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/u);
assert(["healthy", "absent", "disabled", "stalled"].includes(sink));
const demand = requireResource({
  resource: TelemetryRuntimeResource,
  reason: "Local outcome test",
});
let runtime;
let selected;
let telemetry;
let hostStops = 0;
let deadlines = 0;

async function start(plugin, role, surface) {
  const app = defineApp({ id: "outcome", plugins: [plugin] });
  const harness = {
    id: "qualified.host",
    roles: [role],
    surfaces: [surface],
    async mount(input) {
      [selected] = input.mountReadyPayloads[0].payload;
      return {
        stop: async () => {
          hostStops++;
        },
        readiness: async () => ({
          launchIdentity: input.launchIdentity,
          harnessId: this.id,
          kind: "readiness",
          status: "passing",
          findings: [],
        }),
      };
    },
  };
  const profile = defineRuntimeProfile({
    id: "test",
    harnesses: [harness.id],
    configSources: [{ kind: "test" }],
    providers: [
      providerSelection({
        resource: TelemetryRuntimeResource,
        provider: defineOpenTelemetryNodeRuntimeProvider({
          releaseDeadline: () => {
            deadlines++;
            return {
              deadlineMonotonicMilliseconds: performance.now() + (sink === "stalled" ? 300 : 2000),
            };
          },
        }),
        config: { kind: "runtime.config", key: "telemetry" },
      }),
    ],
  });
  const selectedProcess = defineProcessCatalog({
    main: { id: role, roles: [role], harness: harness.id },
  }).main;
  const launch = defineEntrypoint({
    id: "demo",
    app,
    profile,
    process: selectedProcess,
    identity: {
      app: app.id,
      process: selectedProcess.id,
      entrypoint: "demo",
      deployment: "test",
      source: "demo",
    },
  });
  const processIdentity = {
    serviceName: "outcome-proof",
    processRole: role,
    processInstanceId: "synthetic",
  };
  const exporter = (signal) => ({
    url: endpoint + "/v1/" + signal,
    headers: {},
    // A hung exporter must be retired by process release, well before its own timeout.
    timeoutMilliseconds: sink === "stalled" ? 5000 : 1200,
  });
  const config =
    sink === "disabled"
      ? { enabled: false, processIdentity }
      : {
          enabled: true,
          processIdentity,
          defaultAttributes: {},
          exportedAttributePaths: paths,
          exportedNames: ["probe.terminal", "proof"],
          traces: exporter("traces"),
          metrics: exporter("metrics"),
          logs: exporter("logs"),
          metricExportIntervalMilliseconds: 60000,
          constructionCleanupTimeoutMilliseconds: 500,
        };
  runtime = await startApp(launch, {
    sources: { appRoot: process.cwd(), test: { telemetry: config } },
    integrations: [{ surface, harness }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 2500 },
  });
}

async function host() {
  const modes = ["healthy", "throw", "reject", "pending", "off", "absent"];
  const tool = defineTool({
    id: "observe",
    description: "Exercise local outcomes",
    input: toolSchema.object({ observer: toolSchema.string() }),
    effect: function* (ctx) {
      const resource = ctx.resources.get(demand);
      telemetry ??= resource;
      assert.equal(telemetry, resource);
      const root = trace.getActiveSpan()?.spanContext();
      const result = yield* Effect.promise(() =>
        qualify(scenario, ctx.input.observer, modes.indexOf(ctx.input.observer) * 1000)
      );
      return { ...result, root: root && [root.traceId, root.spanId] };
    },
  });
  const plugin = defineAgentToolPlugin.factory()({
    capability: "proof",
    services: {},
    resourceRequirements: [demand],
    tools: [tool],
  })();

  await start(plugin, "agent", "agent/tools");
  const runs = [];
  for (const observer of modes) runs.push(await selected.invoke({ observer }));
  return { runs };
}

async function inspect() {
  assert(["success", "value", "handled", "propagated", "defect", "interrupt"].includes(scenario));
  let rawError, serviceExit, commandExit, presentation, finalError;
  let finalizers = 0;
  const service = defineService({ id: "sample.lookup", deps: {} });
  const contract = service.oc.router({ lookup: service.oc.errors({ FORBIDDEN: {} }) });
  const lookup = sealService(service, {
    contract,
    construct({ clients }) {
      const base = implement(contract).$context();
      const router = base.router({
        lookup: base.lookup.effect(function* ({ errors }) {
          return yield* Effect.onExit(
            Effect.gen(function* () {
              if (scenario === "success") return 0;
              if (scenario === "value") return 1;
              if (scenario === "defect") {
                rawError = new Error("PRIVATE_FAILURE");
                return yield* Effect.die(rawError);
              }
              if (scenario === "interrupt") return yield* Effect.interrupt;
              rawError = errors.FORBIDDEN({ message: "PRIVATE_REJECTION" });
              return yield* Effect.fail(rawError);
            }),
            (exit) =>
              Effect.sync(() => {
                serviceExit = exit;
              })
          );
        }),
      });
      return {
        kind: "service.client.construction-bound",
        serviceId: service.id,
        withInvocation: () =>
          clients.bind({
            context: () => ({}),
            createNativeClient: (opts) => createRouterClient(router, opts),
          }),
      };
    },
  });
  const command = createOclifCommand({
    id: "inspect",
    args: {},
    flags: {},
    effect: function* ({ clients, resources }) {
      telemetry = resources.get(demand);
      const call = clients.lookup.withInvocation({ invocation: undefined }).lookup();
      const result =
        scenario === "handled"
          ? Effect.catchIf(
              call,
              (error) => error.code === "FORBIDDEN",
              (error) => {
                assert.equal(error, rawError);
                return Effect.succeed(1);
              }
            )
          : call;
      return yield* Effect.onExit(result, (exit) =>
        Effect.sync(() => {
          commandExit = exit;
        })
      );
    },
    present(value) {
      presentation = value;
      process.exitCode = value;
    },
  });
  const plugin = defineCliTopicPlugin.factory()({
    capability: "demo",
    services: { lookup: useService(lookup) },
    resourceRequirements: [demand],
    commands: [command],
  })();

  class Inspect extends Command {
    static id = "inspect";
    async run() {
      const { args, flags } = await this.parse(Inspect);
      await start(plugin, "cli", "cli/commands");
      const result = await selected.invoke({ args, flags });
      await selected.source.present(result, this);
      return result;
    }
    async finally(error) {
      finalizers++;
      finalError = error;
    }
  }

  let rejected = false;
  try {
    const value = await Inspect.run([], {
      root: process.cwd(),
      userPlugins: false,
      devPlugins: false,
    });
    assert.equal(value, presentation);
    assert.equal(finalError, undefined);
  } catch (error) {
    if (!commandExit || Exit.isSuccess(commandExit)) throw error;
    assert.equal(error, finalError);
    assert.equal(error, Cause.squash(commandExit.cause));
    if (rawError) assert.equal(error, rawError);
    rejected = true;
    process.exitCode = 1;
  }
  function flags(exit) {
    assert.ok(exit);
    if (Exit.isSuccess(exit)) return { success: exit.value };
    return {
      fail: Cause.hasFails(exit.cause),
      defect: Cause.hasDies(exit.cause),
      interrupt: Cause.hasInterrupts(exit.cause),
    };
  }

  assert.equal(finalizers, 1);
  if (!rejected) assert.equal(commandExit.value, presentation);
  return { service: flags(serviceExit), command: flags(commandExit), presentation, rejected };
}

let result, shutDownMs;
try {
  result = await (["direct", "evlog"].includes(scenario) ? host() : inspect());
} finally {
  if (runtime) {
    const start = performance.now();
    const first = runtime.stop();
    assert.equal(runtime.stop(), first);
    await first;
    shutDownMs = Math.round(performance.now() - start);
  }
}
const callbacks = await Effect.runPromise(telemetry.readExportCallbackAccounting());
assert.equal(hostStops, 1);
assert.equal(deadlines, 1);
assert.equal(runtime.finalization().state, "settled");
console.log(
  JSON.stringify({ ...result, availability: telemetry.availability, shutDownMs, callbacks })
);
