# Habitat SDK Package Router (`@habitat-ai/sdk`)

## Purpose

- Ship Habitat's public local runtime as one conventional npm SDK.
- Bundle the retained private telemetry, runtime-schema, cold
  runtime-definition, and complete runtime-derivation owners behind isolated
  public surfaces.
- Transport the repository's generic Habitat blueprint bytes from the canonical
  `.habitat/blueprints` tree as generated package assets. The app terminal bundles
  the admitted private runtime implementations for selected-process startup.

## Scope

- Applies to `packages/core/sdk/**`.

## Boundaries

- The public root is empty. Authoring and terminal operations live on explicit
  public subpaths; no workspace client compatibility alias remains.
- `@habitat-ai/sdk/service` exposes cold complete service authoring and the
  canonical five-lane service boundary, its disjoint module-context projection, host-neutral
  procedure metadata, analytics and observability middleware, and their
  required capability ports. The projection cannot contain `deps`, `scope`,
  `config`, `invocation`, or `provided`; neither context type binds or executes
  a service.
- `standard` and `TypeBoxStandardSchema` are available only through
  `@habitat-ai/sdk/service/schema`.
- `@habitat-ai/sdk/plugins/server` exposes the public and trusted-internal
  server plugin builders plus native oRPC implementers. Synchronous and Promise
  handlers stay native oRPC handlers; Effect handlers stay owned by the
  official Effect-oRPC extension. `@habitat-ai/sdk/plugins/server/effect` is
  the service-implementation-owned, side-effect-only bootstrap for that exact
  extension and exports no Habitat runner.
  Explicit named `useWorkflowDispatcher` groups expose typed event admission
  through already selected client resources without selecting target async
  execution. Admission contracts remain usable without the optional Inngest peer;
  the native client owns sending, serialization, retries and event fan-out.
- `@habitat-ai/sdk/plugins/async` exposes cold workflow, schedule, and consumer
  declarations with explicit native orchestration callbacks and event/cron
  triggers. `@habitat-ai/sdk/plugins/async/effect` adds the cold async step
  descriptor builder and invocation-owned `stepEffect` bridge. Actual step
  callbacks alone acquire bounded process execution capabilities; memoized
  steps remain native. Neither face imports or materializes a native host.
- `@habitat-ai/sdk/plugins/cli` exposes cold topic membership and service uses;
  `plugins/cli/effect` owns command Effect descriptors, and `plugins/cli/schema`
  projects the native schema authoring vocabulary. `plugins/cli/oclif`
  provides import-safe native authoring helpers with an optional Oclif type peer.
  Native Args/Flags parsers and flag relationships remain the admission vocabulary;
  the companion adds no validation DSL or parser. The native host admits input
  before invoking live SDK startup. Cold declarations and native discovery are
  not live Habitat resource acquisition.
  The CLI package, not the SDK, owns native discovery,
  parsing, dispatch, output draining, and host lifecycle.
- `@habitat-ai/sdk/plugins/web` exposes the cold web app projection builder
  and disjoint module-or-Effect route contracts. Route-module loaders remain
  lazy definition data and are excluded from serializable projection facts.
  `plugins/web/effect` exposes cold request-time Response bodies; route IDs
  supply their occurrence identity. Explicit process resources use ordinary
  procedure context. Neither face owns a browser runtime, router, DOM mount,
  build execution, adapter or native lifecycle.
- Implemented app, Effect, execution, service, resource, provider, profile, and
  runtime-schema authoring faces project cold definition capabilities or inert
  shared invocation types. The curated Effect API uses native Effect values;
  the SDK defines no interpreter or competing runtime.
  `effect/context` and `effect/wrap` expose only exact native wiring types.
  Process-owned service client assembly supplies the official bridge's context,
  decoration and admission tracking without exposing provisioning values or a
  raw runtime. The execution face adds no terminal.
  `@habitat-ai/sdk/runtime/profiles` is the sole cold provider-selection face.
  `@habitat-ai/sdk/runtime/providers` exposes only `defineRuntimeProvider` and
  the four provider/build/resource-map types. The separate
  `@habitat-ai/sdk/runtime/providers/effect` face exposes only `providerFx` and
  the five provider-plan types. Neither provider face exports the private plan
  witness/accessor, the raw Effect namespace or runtime authority, a runner, or an alternate
  constructor. These faces expose no `startApp`, managed runtime, native
  harness, or observation read model.
- `@habitat-ai/sdk/runtime/derivation` is the sole public derivation face. It
  exposes exactly three runtime values and twenty-six type-only contracts from
  the private owner, with no second implementation or public error API.
- `@habitat-ai/sdk/runtime/harnesses` exposes only the exact import-safe native
  companion contract types, including bounded process access and definition-owned
  launch identity. It exports no live values, private mounting handles, host
  imports, registration singleton, or lifecycle controller.
- The separate `@habitat-ai/sdk/runtime/harnesses/elysia` face exposes the cold
  `createElysiaHarness` and `createWebRpcHarness` factories and exact companion
  types. For a built root web module and internal RPC on one listener, register
  the same web RPC descriptor on both surfaces. Only native mount dynamically
  imports the optional Elysia peer. Keep one integration representation.
- `@habitat-ai/sdk/plugins/server/local` exposes the cold
  `defineServerLocalPlugin` declaration and `useService`. Its scoped
  subscription receives only declared resources. Each pass receives fresh
  clients. Select `createLocalHarness` from
  `@habitat-ai/sdk/runtime/harnesses/local` for `server/local`. The app owns
  buffering, identity and retry signals.
- `@habitat-ai/sdk/plugins/server/mcp` exposes the cold `defineServerMcpPlugin`
  declaration, `useService` and the key-bound `mcpHttpCaller` helper.
  `@habitat-ai/sdk/runtime/harnesses/mcp` exposes the matching
  `createMcpHarness` factory and configuration. Select one catalogue through
  `server/mcp`. Keep the native transport, process bindings, application
  grants and deployment connector with their respective owners.
- `@habitat-ai/sdk/runtime/harnesses/inngest` exposes the cold native Serve or
  Connect companion. Its configuration selects an existing process resource
  holding the native client. The same client materializes and mounts exact
  selected functions. Public mount payload types are opaque and vendor-free;
  no private function-bundle methods escape through app declarations.
- `@habitat-ai/sdk/runtime/observation` exposes only diagnostic, catalog,
  topology and telemetry contract types. It exports no collector factory,
  observation port implementation, storage, native sink or control surface.
- `@habitat-ai/sdk/runtime/harnesses/desktop` exposes the installed Mac menu
  entry, its Resources locator and the local packager. Resolve the existing
  process before adding the stock Open selection. Keep native AppKit sources
  in the harness owner and ship them with the SDK. Background callbacks,
  product commands and service grants stay outside this menu.
- `@habitat-ai/sdk/runtime/harnesses/web` exposes the cold native Bun factory.
  Native mount loads exact selected HTMLBundle route modules and serves lowered
  Request-to-Response callbacks. Bun owns matching, assets and transport stop;
  process invocation tracking separately retains body cancellation cleanup.
  The underlying source's native cancel promise owns its hidden work.
- `@habitat-ai/sdk/app` alone exposes `startApp` and its one-process result and
  options. It composes actual derivation, compilation, ordering, provisioning,
  binding, lowering and mounting of the exact supplied entrypoint. Explicit
  integration registrations resolve selected IDs; they never reselect a process.
  Compiler and bootgraph implementations remain private, with no public face.
  Mounting owns native stop coordination; observation owns read models. The SDK
  adds neither a runtime engine nor a sibling/whole-app lifecycle controller.
- Qualified telemetry provisioning tests consume the resource/provider-owned
  private runtime identity and adapter as source. Keep their definition witness
  in the same runtime assembly; do not bundle a second copy into the legacy
  private resource package. The existing telemetry face projects these exact
  cold declarations so process demand and profile supply can select them through
  ordinary public SDK imports without exposing acquisition or native leases.
  The standalone Bun `test/fixtures/server-runtime.ts` owns terminal composed
  server acceptance, including the real OTLP receiver. `async-runtime.ts`
  owns composed Serve/Connect acceptance with the pinned native Dev Server and
  real OTLP receipt; native harness and
  process owners retain their isolated tests. Native harness acceptance targets
  invoke this fixture after the SDK build without importing SDK source into a
  private runtime implementation or creating a nested Nx scheduler.
  `process-isolation.ts` owns the driver for independently built server and
  async children of one temporary complete app@2. Its setup installs a packed
  SDK with one native dependency realm and validates native app laws before
  separately typechecking and building the public-import-only child entries.
  Qualify `restricted-build` first with only the example's dependencies and
  development types. Neither the app nor the packed SDK may resolve Inngest.
  Then install the native peers and check both app@2 instances.
  Keep delivery checks on the files that ship,
  including uncalled chunks and source maps. Derive all roots against the
  complete app before restricting membership in the build.
  Fixture IPC and explicit stop, failure and restart controls are test-only,
  not a product app, repository Nx project, or production lifecycle controller.
  `workflow-admission.ts` owns server-only publication acceptance against the
  native Dev Server and independent native receivers, including exact payload
  forwarding, event ID receipts and canceled/unawaited native send drain.
  `web-runtime.ts` installs the packed SDK and builds native web fixtures in
  unsplit and split/minified forms. Both execute without source and fetch real
  HTML/JavaScript/CSS plus request-time Effect, cancellation and response-body
  cleanup before resource release. This is not a product app or browser runtime.
- `@habitat-ai/sdk/telemetry` exposes the provider-neutral telemetry contract
  and declarative OpenTelemetry Node configuration, plus the resource-owned
  `TelemetryRuntimeResource` and `defineOpenTelemetryNodeRuntimeProvider` cold
  declarations assembled in the SDK's definition realm. `createRpcFetch` binds a
  native oRPC link to the selected resource. The Elysia and web RPC harnesses
  resolve the listener's optional `httpTracing` policy at mount, after resource
  selection. Habitat runtime provisioning keeps acquisition, the lease,
  exporter factories and instrumentation setup private. Service, plugin, and
  command authors add only optional semantic enrichment through their owning surfaces.
- Other low-level service constructors, resource contracts, provider
  factories, and all implementation package identities stay private and must
  be bundled out of both JavaScript and declarations.
- Third-party runtime libraries remain ordinary npm dependencies. Elysia and
  Inngest are exact optional peers, loaded only by their selected native hosts.
  Native async authoring types use the Inngest peer; unrelated app/service
  declarations must remain usable without either optional host installed.
- CLI app composition selects concrete filesystem, source-inventory, and
  rule-evaluation providers and the catalog service. Those private packages
  consume public SDK authoring and are not bundled into the SDK. The retained
  private telemetry source assembly is unchanged.
- Blueprint assets are copied only at build time. Do not create a second
  tracked blueprint tree below this package.

## Behavior

- Each terminal start realizes one supplied entrypoint and explicit source
  inputs. CLI workspace paths, environment interpretation, and native tool
  configuration belong to the CLI app and its selected resource providers.
- The TypeBox bridge retains TypeBox 1.4.9 as its sole validation authority.
- [habitat-pack.json](habitat-pack.json) is the closed protocol-2 policy
  envelope. Keep one group per kind with an ordered list of shipped versions
  and a single placement. Derive member paths from identity. The version-1
  resource and service members preserve their released bytes; each version-2
  member is a complete successor with the same law and structure and narrowed
  Grit acquisition.
  `service@3` preserves that complete service closure while projecting the
  official Effect-oRPC bootstrap through the terminal SDK for SDK-consuming
  services.
  `runtime-derivation@1` preserves its immutable topology-only closure;
  `runtime-derivation@2` independently closes the finished derivation owner;
  selected `runtime-derivation@3` preserves that contract while admitting
  closed owner-local TypeScript helper and proof subdirectories.
  `runtime-definition@1` preserves the immutable original definition closure;
  `runtime-definition@2` independently closes the provider-plan authoring
  owner and its behavior proofs. Selected `runtime-definition@3` preserves
  that contract with the same closed helper and proof grammar.
  The immutable `runtime-bootgraph@1` and `runtime-compiler@1` predecessors
  remain independently resolvable. Their selected complete version-2
  successors admit private helper and proof subdirectories. All compiler and
  bootgraph policy-pack membership is asset carriage rather than an
  implementation or public-face edge.
  Shipped files are not members merely by being present.
  `runtime-harnesses@1` remains immutable; its complete version-2 successor
  admits the owner-local `elysia/` native host beside generic contracts.
  Version 3 independently carries that closure plus `inngest/`.
  Version 4 admits `web/`, version 5 adds `mcp/` and version 6 adds `local/`.
  Selected version 7 adds `desktop/*.ts`, the four named Swift sources in
  `desktop/macos/` and `test/macos/Trial.swift`. Earlier versions stay immutable.
- The selected package owns reusable definitions, versions, runner assets, and
  policy-pack provenance. Repository manifests alone select instances and
  qualified overlays remain repository-owned.
- A member path locates one immutable, self-contained closure. Versions do not
  use `include`, `contains`, inheritance, or cross-version asset traversal.
- Each selected definition exposes only its required `project` anchor;
  source-specific structure scopes carry blueprint-owned `src/**` paths.

## Flow

- `src/index.ts` exports nothing. `src/service/index.ts` owns the generic
  service authoring surface; `src/service/procedure-context.ts` owns only the
  readonly boundary-lane and disjoint module-projection types; and
  `src/service/schema.ts` separately assembles the private runtime-schema owner.
  App, Effect, execution, and runtime entry modules project implemented cold
  definition capabilities. The two `src/runtime/providers` entries directly
  project the exact provider descriptor and provider-plan authoring faces.
  `src/runtime/derivation/index.ts` directly projects the one private
  derivation owner without wrapping or duplicating it.
  The `src/plugins/*` entries project only the corresponding private cold
  definitions and native oRPC authoring values; they do not introduce a host,
  loader, adapter, dispatcher, or execution runner. `src/telemetry.ts` assembles the private
  telemetry resource and OpenTelemetry Node provider without selecting or
  acquiring that provider for a consumer.
- Later runtime and harness owners attach foundational telemetry exactly once
  per selected process lease. Business-logic authors may add semantic
  enrichment, but never repeat exporter configuration, provider acquisition,
  or baseline instrumentation.
- `tsdown` bundles workspace implementation owners into `dist` and leaves only
  declared third-party dependencies external.
- This project selects `terminal-sdk@1` in [habitat.toml](habitat.toml).
  Keep new source modules and test helpers in TypeScript. The web and
  restricted-build fixtures have separate scopes for their native assets.
- The build copies the distinct directories named by `habitat-pack.json` from
  `.habitat/blueprints` into `dist/blueprints`. When adding a kind, include
  the directory in the Nx build inputs and the independent installed-package
  inventory. Exact producer definitions resolve
  as inert duplicates of the package authority; drift at the same identity is
  rejected.
- The copied and hashed build-input inventory contains the exact manifest-listed
  blueprint directories and inputs. Owner policy assets do not create
  additional public implementation entrypoints.

## Interfaces

- Empty package root: `@habitat-ai/sdk`.
- Public service authoring substrate: `@habitat-ai/sdk/service`.
- Public service schema adapter: `@habitat-ai/sdk/service/schema`.
- Public server plugin authoring: `@habitat-ai/sdk/plugins/server` and the
  implementation bootstrap `@habitat-ai/sdk/plugins/server/effect`.
- Public host-neutral async authoring: `@habitat-ai/sdk/plugins/async` and
  `@habitat-ai/sdk/plugins/async/effect`.
- Public cold web authoring: `@habitat-ai/sdk/plugins/web` and
  `@habitat-ai/sdk/plugins/web/effect`.
- Public CLI topic authoring: `@habitat-ai/sdk/plugins/cli`,
  `@habitat-ai/sdk/plugins/cli/effect`, `@habitat-ai/sdk/plugins/cli/schema`,
  and `@habitat-ai/sdk/plugins/cli/oclif`.
- Public cold runtime authoring: `@habitat-ai/sdk/app`,
  `@habitat-ai/sdk/effect`, `@habitat-ai/sdk/execution`, and implemented
  `@habitat-ai/sdk/runtime/*` subpaths.
- Public native wiring types: `@habitat-ai/sdk/effect/context` and
  `@habitat-ai/sdk/effect/wrap`.
- Public cold provider authoring: `@habitat-ai/sdk/runtime/providers` and
  `@habitat-ai/sdk/runtime/providers/effect`.
- Public complete runtime derivation: `@habitat-ai/sdk/runtime/derivation`.
- Public type-only companion contract: `@habitat-ai/sdk/runtime/harnesses`.
- Public cold Elysia companion: `@habitat-ai/sdk/runtime/harnesses/elysia`.
- Public cold Inngest companion: `@habitat-ai/sdk/runtime/harnesses/inngest`.
- Public cold local companion: `@habitat-ai/sdk/runtime/harnesses/local`.
- `src/runtime/testing/mcp.ts` builds only the opt-in test entry
  `@habitat-ai/sdk/testing/mcp`. Only tests own the proxy lifetime.
  Keep it out of server definitions and normal runtime imports.
- Public cold MCP companion: `@habitat-ai/sdk/runtime/harnesses/mcp`.
- Installed Mac menu: `@habitat-ai/sdk/runtime/harnesses/desktop`.
- Public cold Bun web companion: `@habitat-ai/sdk/runtime/harnesses/web`.
- Public type-only read models: `@habitat-ai/sdk/runtime/observation`.
- Public telemetry substrate: `@habitat-ai/sdk/telemetry`.
- Public assets: `@habitat-ai/sdk/habitat-pack.json` and
  `@habitat-ai/sdk/blueprints/*`.
- Ordinary package metadata: `@habitat-ai/sdk/package.json`.

## Routing

- [[../../AGENTS|Packages router]]
- [[../../../resources/telemetry/AGENTS|Private telemetry resource]]
- [[../runtime/schema/AGENTS|Private runtime-schema owner]]
- [[../runtime/definition/AGENTS|Private runtime-definition owner]]
- [[../runtime/derivation/AGENTS|Private runtime-derivation owner]]
- [[../runtime/compiler/AGENTS|Private runtime-compiler owner]]
- [[../runtime/bootgraph/AGENTS|Private runtime-bootgraph owner]]
- [[../runtime/substrate/effect/AGENTS|Private Effect provisioning owner]]
- [[../runtime/process-runtime/AGENTS|Private service binding and execution owner]]
- [[../runtime/harnesses/AGENTS|Private native harness contract owner]]
- [[../runtime/observation/AGENTS|Private observation owner]]
- [[../runtime/mounting/AGENTS|Private mounting owner]]

## Validation

- Run `bunx nx show project @habitat-ai/sdk --json` and confirm its package root,
  public npm tag, and build inputs.
- Run `bunx nx run @habitat-ai/sdk:typecheck` and
  `bunx nx run @habitat-ai/sdk:build`.
- SDK typechecking and tests both depend on the SDK build. The child
  fixtures import the public declarations and JavaScript from `dist`.
  Run `bunx nx run @habitat-ai/sdk:test` from a clean checkout to exercise
  that dependency.
- Inspect `dist/index.js` and `dist/index.d.ts` for private workspace package
  names, and inspect the packed tarball for `dist/blueprints`.
