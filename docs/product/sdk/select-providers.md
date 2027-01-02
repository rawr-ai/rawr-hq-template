# Connect a service to its dependencies

## Select providers for a service

Use `providerSelection({ provider })` when the provider alone expresses your
choice. The helper fills in `resource` with the provider's exact `provides`
descriptor. If the app requires a particular contract, use
`providerSelection({ resource, provider })`. TypeScript can check the pair
while both inputs retain their specific descriptor types. Both forms accept
the same `config`, `instance`, `role` and `lifetime` options.

Export each resource descriptor once and import it from the same contract
module in consumers and providers. Within a process, startup checks every
bound requirement against the provider's `provides` by reference. Even a
second copy of the same contract with the same ID fails before acquisition.
If a dependency or bundle loads two copies, deduplicate the contract package
or share its export. A separately supervised worker can load its own copy
as long as its consumers and providers share that copy.

### Start with one resource

The following snippets work together. In a package, keep the descriptor in
the resource contract, the factory in its provider and the selection in the
app profile. The clock value type belongs to the contract.

```ts
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource } from "@habitat-ai/sdk/runtime/resources";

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
```

### Add a second provider and service dependency

The service asks for a clock and a date formatter. The app selects the
implementations. Here the formatter uses British English and UTC, so the
result stays the same across machines in different time zones.

```ts
import { defineService, resourceDep, type ServiceConstructorInput } from "@habitat-ai/sdk/service";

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
```

### Connect the service to the app

This example builds a standalone router. Its local `Context` uses
`ServiceBoundaryContext` directly. In a generated service, [declare the
five fields in `base.ts`](author-service.md#customize-a-generated-service) and let the module
pass only the capabilities its handler needs.

The service uses the two values through `deps`. Its implementation adds the
Effect context to the five service fields. Habitat forwards native options
so the runtime's interceptors can keep admitted work alive during shutdown.

```ts
import type { EffectContext } from "@habitat-ai/sdk/effect/context";
import "@habitat-ai/sdk/plugins/server/effect";
import { sealService, type ServiceBoundaryContext } from "@habitat-ai/sdk/service";
import { type as schemaType } from "@orpc/contract";
import { implement } from "@orpc/server";

type Empty = Readonly<Record<string, never>>;
type Context = ServiceBoundaryContext<Deps, Empty, Empty, Empty, Empty>;
type ImplContext = Context & { readonly "effect/context": EffectContext<never> };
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
```

The CLI topic uses the sealed service. Selecting the topic in the CLI process
makes both dependencies required. The profile supplies their providers.
Use the [generated Greeting CLI setup](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.47.0/apps/habitat/README.md#run-a-first-command)
for this part. To typecheck it separately, include `@oclif/core@5.1.18`,
the SDK's optional Oclif peer.

```ts
import { defineApp, defineEntrypoint, defineProcessCatalog } from "@habitat-ai/sdk/app";
import { defineCliTopicPlugin, useService } from "@habitat-ai/sdk/plugins/cli";
import { createOclifCommand, type OclifCommandContext } from "@habitat-ai/sdk/plugins/cli/oclif";

const services = { today: useService(today) };
const command = createOclifCommand({
  id: "today",
  enableJsonFlag: true,
  args: {},
  flags: {},
  effect: function* ({ clients }: OclifCommandContext<{}, {}, typeof services>) {
    const date = yield* clients.today.withInvocation({}).read();
    return { date };
  },
  present: (value, cli) => cli.log(value.date),
});
const topic = defineCliTopicPlugin({
  capability: "calendar",
  services,
  commands: [command],
});
const app = defineApp({ id: "calendar", plugins: [topic] });
const { cli } = defineProcessCatalog({ cli: { id: "cli", roles: ["cli"], harness: "argv" } });
const entrypoint = defineEntrypoint({
  id: "today",
  app,
  profile,
  process: cli,
  identity: { app: app.id, process: cli.id, entrypoint: "today", deployment: "local", source: "cli" },
});
```

These definitions are cold. To run the command, start from the
[generated Greeting host](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.47.0/apps/habitat/README.md#run-a-first-command).
Use the same harness ID in the CLI process, profile and `createOclifHost`.
This example uses `argv`. Greeting uses `greeting.oclif`. Keep three
files in `apps/greeting` together when adapting the host.

* `cli.ts` derives one source bundle from the selected entrypoint. Export
  its `COMMANDS` and re-export `FINALLY_HOOK` from `@habitat-ai/cli/host`.
* `package.json` points Oclif’s explicit command discovery and `finally`
  hook at those exports in `./dist/cli.js`. If discovery differs from the
  selected inventory, check these entries and rebuild before changing the topic.
* `src/index.ts` gives the same bundle to `createOclifHost`. The host calls
  `startApp` with its integration and waits for native shutdown. Adding a
  service dependency needs no new startup hook.

### Choose a service configuration key in the app

**Different values.** Keep the same topic in both apps. Suppose your
command calls `clients.reader` and the sealed `reader` service declares a
string config schema. Bind the logical key once in the topic.

```ts
import { defineCliTopicPlugin, useService } from "@habitat-ai/sdk/plugins/cli";

const selection = useService(reader, {
  binding: { config: { kind: "runtime.config", key: "READER" } },
});
export const topic = defineCliTopicPlugin({
  capability: "calendar", services: { reader: selection }, commands: [command],
});
```

Both apps select `plugins: [topic]`. Keep the CLI harness selected and
supply an absolute `sources.appRoot` for each launch. Set
`configSources: [{ kind: "env", prefix: "EAST_" }]` in one profile and
use `"WEST_"` in the other. Give each `startApp` call its own `sources.env`,
such as `{ EAST_READER: "east-marker" }` or `{ WEST_READER: "west-marker" }`.
The prefix changes the environment variable each process reads.

**Different keys.** If one app selects `WORK` and the other selects `HOME`,
replace the fixed topic with a function in the topic package. Both apps
reuse the command and sealed service. Each builds its own topic before
calling `defineApp`.

```ts
import { defineCliTopicPlugin } from "@habitat-ai/sdk/plugins/cli";
import type { ServiceUse } from "@habitat-ai/sdk/service";

export function topicFor(selection: ServiceUse<typeof reader>) {
  return defineCliTopicPlugin({
    capability: "calendar", services: { reader: selection }, commands: [command],
  });
}
```

Import `topicFor` and the reader handle into the app.
Take the allowed keys from an existing source for the reader.
Here the profile uses `configSources: [{ kind: "memory" }]` and the launcher
passes `readerValues` as `sources.memory`. The markers stand in for test data.

```ts
import { defineApp } from "@habitat-ai/sdk/app";
import { useService } from "@habitat-ai/sdk/plugins/cli";

const readerValues = { WORK: "work-marker", HOME: "home-marker" };

function readerFor(key: keyof typeof readerValues) {
  return topicFor(useService(reader, { binding: { config: { kind: "runtime.config", key } } }));
}

const work = defineApp({ id: "work", plugins: [readerFor("WORK")] });
const home = defineApp({ id: "home", plugins: [readerFor("HOME")] });
```

`readerFor("WROK")` fails at the call site. A direct `useService` call accepts
that typo. An open environment dictionary also loses the finite set of names.

**Named instances.** If the app selects a reader by instance, declare
the pairing once and accept only the instance name.

```ts
const readerKeys = {
  primary: "WORK",
  secondary: "HOME",
} as const satisfies Record<string, keyof typeof readerValues>;

function selectReader(instance: keyof typeof readerKeys) {
  return useService(reader, {
    instance,
    binding: { config: { kind: "runtime.config", key: readerKeys[instance] } },
  });
}

const primaryTopic = topicFor(selectReader("primary"));
```

Validate external input against the instance names before calling
`selectReader`. A constructed `ServiceUse` loses the literal instance name.
Swapping two valid keys still compiles. Test the outcome independently
of `readerKeys`, for example by checking that the primary instance uses
`"work-marker"`. Keep real values out of command output and logs.

A provider’s `defaultConfigKey` and any profile override configure that
provider only. A child service with a config schema inherits its parent’s
config reference when available. An explicit child key takes precedence
and must resolve on its own. Omit the reference for a service without a
config schema. Habitat checks required keys and values before providers start.

### Upgrade CLI topics from 0.22

Upgrade the CLI and SDK together. In each CLI topic's `habitat.toml`, select
`blueprint = "plugin-cli-topic"` with `blueprintVersion = 3`. Update the
declaration in the same change, including builder aliases and test fixtures.
An app that already selects the exported value keeps its selection.

* For a fixed topic, replace `defineCliTopicPlugin.factory()({...})()`
  with `defineCliTopicPlugin({...})`. If the app used to call the exported
  factory, import the topic value and put it directly in `plugins`.
* If several topics shared a builder, call `defineCliTopicPlugin` once per
  topic. A package can export both values. The app selects each independently.
* For configuration, export a function that accepts the options and returns
  the definition. For example, this app names each occurrence explicitly.

```ts
export function calendarFor(instance: string) {
  return defineCliTopicPlugin({
    capability: "calendar",
    instance,
    services,
    commands: [command],
  });
}
```

The function runs during app composition. Bind the invocation inside the
command, even when the same definition runs in two apps. Habitat snapshots
membership when the topic is declared. Make a new declaration to change it.

Run the blueprint check and typecheck each topic, its tests and the selecting
apps. The version 1 blueprint can still accept an old builder alias. The 0.23
SDK removed `.factory`, so TypeScript reports `TS2339` where the old call
remains. Exercise each selected command after both checks pass.

### Switch implementations or upgrade an existing profile

To use deterministic time, replace `selectedClock` in the profile with
`providerSelection({ resource: clock, provider: clockProvider("fixed", () => new Date(0)) })`.
With the types inferred above, TypeScript rejects substituting `englishDates`
in that call because `"dates"` and `"clock"` differ. Omitting `resource`
changes what you supply when you switch providers. Remove `selectedClock`
from the example profile and derivation rejects the missing clock before
either provider acquires a value.

Broad `RuntimeProvider` or `ProviderSelection` annotations and unions can
erase the link between a provider and its descriptor. Call the helper before
combining branches. Only the helper fills in an omitted resource. Raw entries
in `profile.providers` require both references. Direct and deserialized data
can bypass the type check. Resolve external IDs to the original objects
before creating selections. Derivation checks
`selection.resource === selection.provider.provides` for every selection,
including unused ones and descriptors with matching IDs.

Existing explicit pairs remain supported. The more precise return type can
expose mistakes and change inference for mixed collections.

- If a conditional chooses between different resource/provider pairs, bind
  each branch first. Use `flag ? providerSelection(a) : providerSelection(b)`
  in place of `providerSelection(flag ? a : b)`.
- If `rows` already holds selections, pass `providers: rows` directly.
  Calling `rows.map(providerSelection)` can lose the link between each
  resource and its provider.
- If you push different selections into a mutable array, annotate the array
  as `ProviderSelection[]` from `@habitat-ai/sdk/runtime/profiles`. Call
  `providerSelection` for each entry so TypeScript checks the individual
  inputs before the array widens them.
- For a generic factory, accept `R extends RuntimeResource` and derive its
  value as `RuntimeResourceValue<R>` from `@habitat-ai/sdk/runtime/resources`.
  A separate key-to-value map can leave the value type unresolved.
- Omit the `resource` key to infer the descriptor. Explicit `null` and
  `undefined` throw, including with exact optional property checks disabled.
