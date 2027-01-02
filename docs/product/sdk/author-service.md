# Write a service and choose its callers

If you already have Greeting, [preview who gains access](#preview-a-new-operation-and-its-callers)
when you add an operation. For two different callers, [select the operations each needs](#give-managed-callers-different-operations).

## Customize a generated service

Use this exercise only when `services/greeting` is free.

Start in an initialized Habitat workspace whose root `package.json` includes
`services/*` in `workspaces`. Generate a service with a `greeting` module.

```sh
bunx nx generate @habitat-ai/cli:service --name=@fixture/greeting-service \
  --directory=services/greeting --module=greeting --operation=greet
```

Replace `services/greeting/src/service/base.ts` with this file. It gives
the greeting module a single capability and leaves the other four fields empty.

```ts
type Empty = Readonly<Record<PropertyKey, never>>;
type Deps = { readonly greeting: { readonly record: () => void } };

export type Context = {
  readonly deps: Deps;
  readonly scope: Empty;
  readonly config: Empty;
  readonly invocation: Empty;
  readonly provided: Empty;
};
```

Supply `deps.greeting.record` when you call `createClient`. The generated
`module.ts` exposes `context.deps.greeting` to handlers as `context.greeting`.
In `services/greeting/src/service/modules/greeting/router/greet.ts`, replace
`void context.greeting;` with `context.greeting.record();`. Keep `return {};`
to satisfy the contract.

The generator selects `service@12` in `services/greeting/habitat.toml`.
For an existing service, [check its selection](upgrade-services.md#select-service-version-12-for-one-owner).
Keep the five fields in the exported type literal in the order shown. You can
omit `readonly` on all five. Add `base` when you introduce root middleware.

In `module.ts`, project only what the operation needs, for example
`next({ context: { greeting: context.deps.greeting } })`. Spreading the whole
`context` into that object fails the check. In a router leaf, use
`context.greeting` in both `.handler` and `.effect`. Versions 8–12 flag direct reads
like `context["deps"]` and destructuring like `({ context: { deps } })` for
all five raw fields. Native oRPC still merges context at runtime. The rule
checks syntax and cannot trace aliases, dynamic keys or helper calls.

Versions 7–12 also allow stores without SQL migrations.
Add a named store such as `src/service/db/stores/ledger.ts`.
The following paths are relative to `src/service/`.

1. In `base.ts`, import `{ os }` from `@orpc/server` and add
   `export const base = os.$context<Context>();` after the type. Declare
   `ledger` as optional in `Context.provided`. The caller supplies the initial context.
2. In `middleware/stores.ts`, export `const middleware = base.middleware(…)`.
   Pass `{ ...context.provided, ledger }` as `provided` to the next step.
3. In `impl.ts`, import `middleware` as `stores` and change the service export
   to `export const service = impl.use(stores);`.
4. In the module's existing `.use(…)` callback, project
   `ledger: context.provided.ledger`. Handlers can now use `context.ledger`.

For persistent storage, declare the required capability with `resourceDep` and
select its provider in the app profile. The provider manages the connection.
The service authorizes the operation, includes changing preconditions in the
native write and checks its outcome before retrying.

Add `db/schema/` for a storage mapping when needed. Supply SQL
migrations when the service changes its database schema.
Put only `.sql` files in `db/migrations/`. Omit that directory for stores
that need no SQL migrations.

```sh
bunx nx run @fixture/greeting-service:typecheck
./node_modules/.bin/habitat check --owner @fixture/greeting-service --json
bunx nx run @fixture/greeting-service:build
```

Check that the selected structure and context rules were evaluated and passed.
For version 12, look for `service_v12_structure` and `service_v12_context_funnel`.
TypeScript checks the field types. The context rule requires the literal above
even when a `ServiceBoundaryContext<…>` alias has the same field types.

Build after editing the service. A standalone caller that declares
`"@fixture/greeting-service": "workspace:*"` imports `createClient` from
`@fixture/greeting-service/client`. That export reads the compiled code and
declarations in `dist/`.

### Choose who calls the service

From `service@8`, each transport declares its own contract and calls the
service through its only package entry, `./client`. In `src/client.ts`, use
the private router from `./service/router.js`. Import `Contract` as a type
when deriving `Client`. The aggregate, its procedures, schemas and module
DTOs stay private.

- For direct Promise callers, keep the generated `createClient`. The caller
  supplies ready dependencies, scope and configuration.
- For managed callers, select the completed router after its last guard.
  Export `const greetingService = sealService(definition, { view: router })`
  when the grant includes every operation, including future additions.
  A CLI topic selects `useService(greetingService)` and calls the injected
  client through `withInvocation`. For HTTP, [bind the verified caller in
  middleware](http-services.md#call-a-managed-service-over-internal-http). A managed-only
  service can omit `createClient`.
- If composition supplies a dependency, a named function such as
  `makeReader(source)` can declare a local `const definition = defineService(…)`
  and return `sealService(definition, { view: router, project: … })` directly.
  Expose the handle type as `type Reader = ReturnType<typeof makeReader>`.
  Consumers pass the returned handle to `useService` or `serviceDep`.
- For both audiences, keep both exports. Direct callers own their client
  lifetimes. Habitat builds the managed client from the selected view and
  forwards native options, including shutdown interceptors.

For a complete client with both exports, run
`bunx nx generate @habitat-ai/cli:example --no-interactive` in a fresh
Habitat workspace and open `services/greeting/src/client.ts`. Greeting selects
service version 12 and exports both paths. The generated `hello` command
uses only `greetingService`. Use the full router when all
callers need every operation. For a narrower client, [select its operations
in the service](#give-managed-callers-different-operations).

Keep the five fields in `base.ts`. In a generated service with managed
callers, use this shape in `src/service/impl.ts`. Include the first import
when using `.effect`.

```ts
import "@habitat-ai/sdk/plugins/server/effect";
import type { EffectContext } from "@habitat-ai/sdk/effect/context";
import { implement } from "@orpc/server";
import type { Context as Base } from "./base.js";
import { contract } from "./contract.js";

type Context = Base & { readonly "effect/context": EffectContext<never> };
export const impl = implement(contract).$context<Context>();
export const service = impl;
```

The runtime supplies `"effect/context"` on managed calls. Direct callers of
this implementation supply their own native Effect context alongside the
five fields.

The default mapping uses ready dependencies. For scope, config and
invocation, Habitat supplies an empty record when the schema is absent.
When you declare a schema, the router receives the validated value,
including `undefined` if the schema accepts it. Each call gets fresh `provided`.
Use these optional fields on the seal only when you need them.

- `project` runs synchronously once per ready binding. Return the fields
  the router requires. For [a host-supplied port](#name-a-capability-the-host-supplies),
  a router that needs only `deps` can use
  `project: () => ({ deps: { controller: projectController(), records } })`.
  Pass through `scope` and `config` when needed. An explicit `undefined`
  stays `undefined` when the router accepts it. Providers own acquisition
  and cleanup.
- `captureInvocation: value => ({ ...value })` runs synchronously once per
  `withInvocation`, after validation. Copy only caller data that must stay
  fixed. Preserve live peers and callbacks by identity. A shallow copy still
  shares nested objects. Without this hook the service receives the validated
  value itself.

Keep `project` free of side effects. Another binding can still fail.
When several clients share a writer, each binding runs its own projection.
Use the writer's ready resource identity to reuse a service-owned scope
and check that its other dependencies match. Start subscriptions or attach
callbacks only after assembly succeeds. Let the responsible provider or
plugin release them on shutdown.

### Preview a new operation and its callers

Open `services/greeting/src/client.ts` in [generated Greeting](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.47.0/apps/habitat/README.md#run-a-first-command).
Both `greetingService` and `createClient` use the full router. **Both gain
the next operation without an edit to `client.ts`.** Follow the handle to
`plugins/cli/topics/greeting/src/services.ts`. The topic gains the method
through `clients.greetings.withInvocation({})`. Its `hello` command still
calls only `greet`.

#### Predict the files

Suppose a `service@11` document service has `docs.read` and `docs.save`.
Compare their contracts and handlers with the context projected by
`module.ts`.

* Another caller needs to save. Reuse `save` and change only the
  [caller selection](#give-managed-callers-different-operations) if needed.
  A sibling service can use `serviceDep` without copying the module.
* Archiving a draft is a distinct action on the same documents. Reuse the
  actor and store. Keep confirmation and revision checks specific to
  `archiveDraft`. [Share a check after validation](#share-a-check-after-input-validation)
  only where it applies.
* Consider a separate module when the responsibility, context, authority
  or lifetime differs. Instance identity can stand alone even with one
  procedure.

For `archiveDraft`, plan four files under `src/service/modules/docs/`.

| Add | Import and include `archiveDraft` in |
| --- | --- |
| `contract/archive-draft.ts` declares input, result and failures | `contract/index.ts` |
| `router/archive-draft.ts` implements `module.archiveDraft` | `router.ts` |

Use lowercase words separated by hyphens for the router filename. Give the
contract file the same name and use `.js` in both imports. Reuse `module.ts`
when it already supplies everything the handler needs.

#### Predict who gains a call

Read each `sealService` in `src/client.ts`, including private ones. Trace
handles and factory results through `useService` and `serviceDep`. Suppose only the editor should gain
`archiveDraft`. Write down what the four files alone would change.

| Current client | Gains `archiveDraft`? | Decision |
| --- | --- | --- |
| Reader selects `read` | No | Leave it alone |
| Editor selects `read` and `save` | No | Add `archiveDraft: router.docs.archiveDraft` under `view.docs` in `src/client.ts` |
| Another handle uses `view: router` | Yes | List its previous leaves explicitly to preserve its access |

Keep a full view when all its callers should gain every new operation.
If only one caller of a shared handle should gain this one, give it a
separate handle with its prior calls and the new one. Preserve every
existing path for the others.

For a full handle with unknown consumers, record “gains `archiveDraft`,
callers unknown.” Resolve that exposure before shipping. Check direct
clients and transport routes separately. A TypeScript `Pick` can hide
a method that still runs.

#### Check the prediction

Compare `git status --short -uall` and `git diff HEAD` with your list.
Rebuild the service before checking callers against its public `./client`
export. Substitute your project names for Greeting’s.

```sh
bunx nx run @example/greeting-service:build
bunx --no-install habitat check --owner @example/greeting-service --json
bunx nx run @example/greeting-topic:typecheck
```

In `applications`, find `ruleId` equal to `service_v12_client_lineage` for
new Greeting projects or `service_v11_client_lineage` for the version 11 example.
Check for `disposition.kind` of `evaluated` and `status` of `pass`.
That rule checks which procedure a path selects. You decide who gets it.

Use the [bound client test](#give-managed-callers-different-operations).
The reader can still read. An archive call with valid input must fail
typechecking on the reader and never enter the handler at runtime. When
the editor calls, the service checks permission and confirmation, then
compares the revision at the write. An approved call on a current revision
writes once. A stale one writes nothing.

### Give managed callers different operations

On `service@11` or `service@12`, use this pattern when callers need different
operations or resources from one service. If both need every operation and the same
resources, keep the [single managed service](#choose-who-calls-the-service).

Suppose `greeting` implements `greet`, `preview` and `inspect`. The greeter
needs a dictionary. The previewer needs templates. Only the direct client
can inspect. Keep one private contract and implementation. In
`src/client.ts`, select each procedure by its original module and name.
An eager oRPC router can serve as the contract, so each selection also
constructs its native client.

The example imports the same resource descriptors as the providers.
Its `Context` accepts the dependencies for either managed caller and an
invocation with a string `actor`. The direct caller supplies the resources
for its full client.

```ts
import { RuntimeSchema } from "@habitat-ai/sdk/runtime/schema";
import { defineService, resourceDep, sealService } from "@habitat-ai/sdk/service";
import { dictionary, templates } from "@fixture/greeting-resources/contract";
import type { RouterContractClient } from "@orpc/contract";
import { createRouterClient } from "@orpc/server";
import { Context as NativeContext } from "effect";
import { Type } from "typebox";
import type { Context } from "./service/base.js";
import type { Contract } from "./service/contract.js";
import { router } from "./service/router.js";

export type Client = RouterContractClient<Contract>;
export type CreateClientOptions = Pick<Context, "deps" | "scope" | "config">;

export function createClient({ deps, scope, config }: CreateClientOptions): Client {
  return createRouterClient(router, {
    context: {
      deps,
      scope,
      config,
      invocation: { actor: "direct" },
      provided: {},
      "effect/context": NativeContext.empty(),
    },
  });
}

const invocation = RuntimeSchema.fromTypeBox(Type.Object({ actor: Type.String() }));
const greetDef = defineService({
  id: "greeting.greet",
  deps: { dictionary: resourceDep(dictionary) },
  invocation,
});
const previewDef = defineService({
  id: "greeting.preview",
  deps: { templates: resourceDep(templates) },
  invocation,
});

export const greeter = sealService(greetDef, {
  view: { greeting: { greet: router.greeting.greet } },
});

export const previewer = sealService(previewDef, {
  view: { greeting: { preview: router.greeting.preview } },
});
```

A plugin declares `preview: useService(previewer)` in `services` and reads
`clients.preview`. A sibling service declares
`deps: { preview: serviceDep(previewer) }` and reads `context.deps.preview`
in its handler. On either client, call
`.withInvocation({ invocation: { actor } }).greeting.preview(...)`.
Habitat [manages the binding](lifecycle.md#decide-who-owns-cleanup).
Bind fresh invocation data for each call. Derive the actor from the authenticated caller. An actor string
alone proves no identity. The service must authorize each operation
against current state. [Run the internal HTTP example](http-services.md#call-a-managed-service-over-internal-http)
to see what happens when the caller loses access.

Pass the router or write the selection inline on every `sealService` call.
This includes a private dependency passed to `serviceDep` and a service
returned by a factory. Keep the original module and operation names,
even when two procedures have identical signatures. Select individual
leaves so adding a sibling cannot expand the grant. A lineage finding on
`preview: router.greeting.inspect` points to a mismatched path. For a
file-level finding, check for aliases, spreads, a whole module, a second
constructor or an extra public export.

Test the injected client inside a [local trigger](local-triggers.md#run-a-service-when-local-state-changes)
with `Effect.gen`. Import `Effect` and `Exit` from `effect` and `assert` from
`node:assert/strict`. Record every entry to the private `inspect` handler in
`inspectCalls`, even when it denies access. Use valid inputs for both methods.

```ts
const greeting = clients.preview.withInvocation({ invocation: { actor } }).greeting;
yield* greeting.preview("before");
const before = inspectCalls.length;
const omitted = yield* Effect.exit(Effect.suspend((): Effect.Effect<unknown, unknown> => {
  // @ts-expect-error The managed view must exclude inspect.
  return greeting.inspect("private");
}));
assert(Exit.isFailure(omitted));
assert.equal(inspectCalls.length, before);
yield* greeting.preview("after");
```

`Effect.suspend` captures a synchronous throw and runs any returned Effect.
The callback annotation keeps the required environment empty. If `inspect`
becomes callable, TypeScript flags the unused directive. An HTTP 404 alone
cannot prove the in-process omission. Separately, revoke access and try a
fresh request ID to check that the service still enforces current permission.

For a direct client with no caller context, export
`RouterContractClient<Contract>` as above. If callers must supply context,
keep the two-argument type alias private. Callers can derive
`ReturnType<typeof createClient>` from the factory without losing that
requirement.

For a service that exports managed handles, declare `@orpc/client` alongside
`@orpc/contract` and `@orpc/server` at the same exact version. Even the
single-handle greeting example can emit a reference to
`@orpc/client` without importing it in source. The generated direct-only
client needs no additional dependency. In a clean consumer
of the packed service, verify that declaration imports resolve and that
an invalid error payload still fails typechecking. A hoisted workspace
can hide a missing dependency.

If Knip reports this pin as unused, keep the declaration check. Add
`"ignoreDependencies": ["@orpc/client"]` to just that service's existing
[Knip workspace entry](https://knip.dev/features/monorepos-and-workspaces#additional-options),
for example `workspaces["services/greeting"]`. Merge with any existing list.
Remove the exception when the service stops exporting managed handles.

### Handle errors from selected calls

For one call, use `Effect.Error<typeof result>` on the Effect returned by
the operation. If a handler accepts any call on a two-level client, derive
its error channel from the binding it actually receives. A direct client
can include errors from operations that this caller cannot reach.

```ts
import type { AnyORPCError } from "@orpc/client";
import type { Effect } from "effect";

// For a plugin that selects greeter as clients.greeter
type View = ReturnType<typeof clients.greeter.withInvocation>;
type Calls = { [K in keyof View]: View[K][keyof View[K]] }[keyof View];
type ServiceError = Effect.Error<ReturnType<Calls>>;
type DeclaredError = Extract<ServiceError, AnyORPCError>;
```

Accept `ServiceError` in the handler. It includes ordinary `Error`.
Use `isDefinedError` from `@orpc/client` before handling a declared error
by code. Keep unexpected failures private.

### Type the options for a direct caller

Service versions 8–12 accept an exported `Pick` directly from `Context` or
`RouterInitialContext`. The generated greeting service uses this declaration.

```ts
export type CreateClientOptions = Pick<Context, "deps" | "scope" | "config">;
```

For custom options, keep the type private in `src/client.ts`. For example,
a service that supplies its own scope, configuration and default invocation
can make the invocation optional.

```ts
type CreateClientOptions = Pick<Context, "deps"> & {
  invocation?: Context["invocation"];
};
```

Use `CreateClientOptions` as the parameter type of `createClient`. Rebuild
the service, then derive the options in the calling package.

```ts
import { createClient } from "@example/greeting-service/client";

type Options = Parameters<typeof createClient>[0];
```

If `service_v12_client_lineage` or `service_v11_client_lineage` flags the
whole file, check two places in `src/client.ts`.

- **Factory body.** Give `createClient` a single return statement, such as
  `return createRouterClient(router, { context: contextFor(input) })`.
  The same rule applies to a locally bound factory. Put construction checks
  and derived values in a private helper that runs synchronously when you
  build the context. Recheck live permissions in service middleware or the
  procedure so revocation takes effect on the next call.
- **Options type.** Remove `export` from a custom options interface, object
  type or intersection. Keep `createClient` public.

### Name a capability the host supplies

If a resource or protocol already defines the capability, import its type
from that owner. When the service specifies what the host must implement,
declare the smallest interface in `src/service/model/ports/`. Use values
owned by that interface or by a shared protocol. Map operation inputs to
those values inside the service. Adding a field to a private request should
leave the host implementation unchanged.

For example, a play service can require a controller from a callback and a
record store from a direct parameter. The controller reads a string by ID and
the store saves that ID. In `src/client.ts`, import and export each required
type by its original name.

```ts
import type { Controller, Records } from "./service/model/ports/index.js";

export type { Controller };
export type { Records };
```

Use those names in the factory signature, for example
`makePlay(projectController: () => Controller, records: Records)`. Export
`type Play = ReturnType<typeof makePlay>` alongside the factory. The host
can implement `Records` in a separate module and let TypeScript check the
callback result at the call site.

```ts
import { makePlay, type Records } from "@fixture/play/client";

const saved = new Set<string>();
const records: Records = {
  save(id) {
    saved.add(id);
  },
};
const play = makePlay(() => ({ read: (id) => id }), records);
```

A sibling that declares `deps: { play: serviceDep(play) }` can use
`ServiceConstructorInput<typeof definition>["deps"]` where its definition
is in scope. If the definition lives inside a factory, name the same
dependencies in the sibling's `src/service/base.ts` through public types.

```ts
import type { Play } from "@fixture/play/client";
import type { ServiceClients, ServiceUse } from "@habitat-ai/sdk/service";

type Deps = ServiceClients<{ play: ServiceUse<Play> }>;
type BoundPlay = Deps["play"];
```

Use `Deps` for `Context["deps"]` and `BoundPlay` for a test double that
implements `withInvocation`. Replace `ReturnType<Play["construct"]>` with
that bound type. The runtime constructs the service. To test construction
itself, start the selected app with test providers and stop it in `finally`.

### Export a topic another package can typecheck

Let TypeScript infer the service map when you use a plugin locally. If
another package imports the plugin, inspect the emitted `.d.ts` file.
TypeScript can copy the service client's types into a CLI topic or a
server plugin. A reference to `@orpc/client` then resolves from the plugin,
where it may be missing. TypeScript can still accept invalid call options
such as `{ signal: 42 }` without reporting the missing dependency.

When that happens, annotate the map itself so the declaration refers to
the service's public handle. For a server/local plugin, use this map with
`defineServerLocalPlugin`. For a CLI topic, import `useService` from
`@habitat-ai/sdk/plugins/cli`.

```ts
import { greetingService } from "@example/greeting-service/client";
import { useService } from "@habitat-ai/sdk/plugins/server/local";
import type { ServiceUse } from "@habitat-ai/sdk/service";

export const services: { readonly greetings: ServiceUse<typeof greetingService> } = {
  greetings: useService(greetingService),
};
```

Build the plugin and typecheck a separate caller against its package
export. Check that `greet({})` and `greet({}, { signal: controller.signal })`
compile. Both `greet({}, 42)` and `greet({}, { signal: 42 })` should fail.
For a topic, inspect each command declaration as well as the index. If a
command's own error type names `ORPCError` from `@orpc/client`, declare that
dependency in the topic package so callers can distinguish domain failures.

### Share a check after input validation

Keep a check used by one operation inline. For two operations that need the
same validated input, group them in one router file such as
`src/service/modules/docs/router/owned.ts`. In this example the module projects
`actor`, `ownerOf`, `read` and `saveIfOwner`. Both contracts declare
`FORBIDDEN` with data `{ id: string }`. The conditional write rechecks
ownership while saving. If a read can wait while ownership changes, check
ownership again at the read too.

Habitat’s TypeBox bridge checks the input and returns the original value on
success, while another Standard Schema implementation can return a transformed
value.

```text
Root and module setup → validate input
├─ Invalid → BAD_REQUEST
├─ public → sibling handler (no .use(requireOwner))
└─ read or save → requireOwner
   ├─ Denied → FORBIDDEN
   ├─ read → handler → read the document
   └─ save → handler → saveIfOwner checks ownership at the write
      ├─ Still the owner → write
      └─ Ownership changed → FORBIDDEN (no write)
```

Versions 8–12 check every router leaf export. Export only operations, keep
helpers and types private, and compose the operations in the module's
`router.ts`.

```ts
import { ORPCError, os } from "@orpc/server";
import { Effect } from "effect";
import { module } from "../module.js";

const requireOwner = os
  .$context<{ actor: string; ownerOf: (id: string) => string | undefined }>()
  .middleware(({ context, next }, input: { id: string }) => {
    if (context.ownerOf(input.id) !== context.actor) {
      throw new ORPCError("FORBIDDEN", { data: { id: input.id } });
    }
    return next();
  });

export const read = module.read.use(requireOwner).handler(({ context, input }) =>
  context.read(input.id)
);
export const save = module.save.use(requireOwner).effect(function* ({ context, input, errors }) {
  const saved = yield* context.saveIfOwner(input.id, context.actor);
  if (!saved) return yield* Effect.fail(errors.FORBIDDEN({ data: { id: input.id } }));
  return input.id;
});
```

Use a fresh `os.$context` here. Calling `module.middleware` can replay root and
module setup. Keep input-independent checks at their existing root or module
boundary. Leave unguarded operations off this policy.

Versions 8–12 check the selected declaration in the same file. An imported policy
can have the right types while reading raw context or skipping the check.
If the operations stay in separate files, keep their validation-dependent
checks inline. Test denial on each operation and confirm the client receives
a defined error. TypeScript can accept a missing declaration.
