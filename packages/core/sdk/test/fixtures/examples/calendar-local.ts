import type { EffectContext } from "@habitat-ai/sdk/effect/context";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource } from "@habitat-ai/sdk/runtime/resources";
import "@habitat-ai/sdk/plugins/server/effect";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { defineServerLocalPlugin, useService } from "@habitat-ai/sdk/plugins/server/local";
import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";
import {
  defineService,
  resourceDep,
  type ServiceBoundaryContext,
  type ServiceConstructorInput,
  sealService,
} from "@habitat-ai/sdk/service";
import { type as schemaType } from "@orpc/contract";
import { implement } from "@orpc/server";
import { Effect, Queue } from "effect";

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

// Subscribe before the first read so changes during that read can wake us.
const changes = new EventTarget();
const datesRead: string[] = [];
const refreshed = Promise.withResolvers<void>();

const refresh = defineServerLocalPlugin({
  capability: "refresh",
  services: { today: useService(today) },
  subscribe: () =>
    Effect.gen(function* () {
      const wakes = yield* Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown);
      const wake = () => Queue.offerUnsafe(wakes, undefined);
      yield* Effect.acquireRelease(
        Effect.sync(() => changes.addEventListener("change", wake)),
        () => Effect.sync(() => changes.removeEventListener("change", wake))
      );
      return wakes;
    }),
  run: ({ clients }) =>
    Effect.gen(function* () {
      const date = yield* clients.today.withInvocation({}).read();
      datesRead.push(date);
      // Simulate two changes during the first pass. One later read covers both.
      if (datesRead.length === 1) {
        changes.dispatchEvent(new Event("change"));
        changes.dispatchEvent(new Event("change"));
      } else {
        refreshed.resolve();
      }
    }),
});

const app = defineApp({ id: "calendar", plugins: [refresh] });
const { server } = defineProcessCatalog({
  server: { id: "server", roles: ["server"], harness: "local" },
});
const entrypoint = defineEntrypoint({
  id: "refresh",
  app,
  profile,
  process: server,
  identity: {
    app: app.id,
    process: server.id,
    entrypoint: "refresh",
    deployment: "local",
    source: "calendar",
  },
});

const started = await startApp(entrypoint, {
  sources: { appRoot: import.meta.dirname },
  integrations: [{ surface: "server/local", harness: createLocalHarness({ id: "local" }) }],
  finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
});
try {
  await refreshed.promise;
  console.log(datesRead.join("\n"));
} finally {
  await started.stop();
}
