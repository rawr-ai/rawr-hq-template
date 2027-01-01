import type { EffectContext } from "@habitat-ai/sdk/effect/context";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource } from "@habitat-ai/sdk/runtime/resources";
import "@habitat-ai/sdk/plugins/server/effect";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { defineServerMcpPlugin, useService } from "@habitat-ai/sdk/plugins/server/mcp";
import { createMcpHarness, type McpHarnessConfig } from "@habitat-ai/sdk/runtime/harnesses/mcp";
import {
  defineService,
  resourceDep,
  type ServiceBoundaryContext,
  type ServiceConstructorInput,
  sealService,
} from "@habitat-ai/sdk/service";
import { type as schemaType } from "@orpc/contract";
import { implement } from "@orpc/server";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

// The profile supplies a clock and a UTC date formatter.
const clock = defineRuntimeResource<"clock", { now(): Date }>({
  id: "clock",
  title: "Clock",
  purpose: "Read the current time",
});

function clockProvider(id: string, now: () => Date) {
  return defineRuntimeProvider({
    id,
    title: id,
    provides: clock,
    requires: [],
    build: () =>
      providerFx.acquireRelease({
        acquire: providerFx.succeed({ now }),
        release: () => providerFx.succeed(undefined),
      }),
  });
}

const systemClock = clockProvider("system", () => new Date());
const selectedClock = providerSelection({ provider: systemClock });

const dates = defineRuntimeResource<"dates", { format(date: Date): string }>({
  id: "dates",
  title: "Dates",
  purpose: "Format a date for display",
});
const englishDates = defineRuntimeProvider({
  id: "dates.en",
  title: "English dates",
  provides: dates,
  requires: [],
  build: () =>
    providerFx.acquireRelease({
      acquire: providerFx.succeed({
        format: (date: Date) => date.toLocaleDateString("en-GB", { timeZone: "UTC" }),
      }),
      release: () => providerFx.succeed(undefined),
    }),
});

const definition = defineService({
  id: "today",
  deps: { clock: resourceDep(clock), dates: resourceDep(dates) },
});
type Deps = ServiceConstructorInput<typeof definition>["deps"];
const profile = defineRuntimeProfile({
  id: "local",
  providers: [selectedClock, providerSelection({ provider: englishDates })],
});

type Empty = Readonly<Record<string, never>>;
type Context = ServiceBoundaryContext<Deps, Empty, Empty, Empty, Empty>;
type ImplContext = Context & { readonly "effect/context": EffectContext<never> };
// Only the service reads both resources. Callers get one operation.
const contract = {
  read: definition.oc.input(schemaType<void>()).output(schemaType<string>()),
};
const impl = implement(contract).$context<ImplContext>();
const router = impl.router({
  read: impl.read.effect(function* ({ context: { deps } }) {
    return deps.dates.format(deps.clock.now());
  }),
});
const today = sealService(definition, { view: router });

// Give the client a single tool. Bind the invocation when the tool runs.
const tools = Toolkit.make(
  Tool.make("read_date", {
    description: "Read today's date in UTC.",
    success: Schema.Struct({ date: Schema.String }),
    failure: Schema.Struct({ message: Schema.String }),
  })
);
const calendar = defineServerMcpPlugin({
  capability: "calendar",
  services: { today: useService(today) },
  register({ clients }) {
    const handlers = tools.toLayer({
      read_date: () =>
        clients.today
          .withInvocation({})
          .read()
          .pipe(
            Effect.map((date) => ({ date })),
            Effect.mapError(() => ({ message: "The date is unavailable." }))
          ),
    });
    return McpServer.toolkit(tools).pipe(Layer.provide(handlers));
  },
});

const app = defineApp({ id: "calendar", plugins: [calendar] });
const { server } = defineProcessCatalog({
  server: { id: "server", roles: ["server"], harness: "mcp" },
});

export function launch(transport: McpHarnessConfig["transport"]) {
  const entrypoint = defineEntrypoint({
    id: transport.kind,
    app,
    profile,
    process: server,
    identity: {
      app: app.id,
      process: server.id,
      entrypoint: transport.kind,
      deployment: "local",
      source: "calendar",
    },
  });
  const harness = createMcpHarness({
    id: "mcp",
    name: "calendar",
    version: "1.0.0",
    protocols: [McpProtocol.v2026_07_28],
    transport,
  });
  return startApp(entrypoint, {
    sources: { appRoot: import.meta.dirname },
    integrations: [{ surface: "server/mcp", harness }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
  });
}
