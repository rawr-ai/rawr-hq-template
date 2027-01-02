# SDK imports and package contents

## Public interface

The package root is intentionally empty. Import the subpath that owns the
operation: `@habitat-ai/sdk/service` for service declarations, and
`@habitat-ai/sdk/app` for app definitions and the live `startApp` entrypoint.

The isolated `@habitat-ai/sdk/service/schema` entry exposes:

- `standard(schema)` adapts a TypeBox 1.4.9 schema to Standard Schema and
  Standard JSON Schema.
- `TypeBoxStandardSchema` is the inferred adapter result type.

The isolated `@habitat-ai/sdk/service` entry exposes the host-neutral service
authoring substrate: procedure metadata, analytics and observability middleware,
service definitions and dependency declarations, and the `AnalyticsClient` and
`Logger` capability contracts they require. Its type-only
`ServiceBoundaryContext` carries exactly the readonly `deps`, `scope`, `config`,
`invocation`, and `provided` lanes. `ServiceModuleContextProjection<T>`
preserves an exact service-internal projection only when none of those five
reserved lane names is present. For a generated service, use the
[context declaration for its selected policy](author-service.md#customize-a-generated-service).
Neither type constructs a context, binds a service, or defines an execution
contract. This entry exposes no workflow, database, feedback, or concrete
adapter mechanics.

For a CLI topic, pass the service uses and command list directly to
`defineCliTopicPlugin` from `@habitat-ai/sdk/plugins/cli`. Select the
result in `defineApp`. Keep a fixed topic when only deployment values change.
[Let the app choose a service key](select-providers.md#choose-a-service-configuration-key-in-the-app)
when it needs to change which configuration the service reads.

Use `createOclifCommand` and `OclifCommandContext` from
`@habitat-ai/sdk/plugins/cli/oclif` to type each command against its own
arguments and flags. `ServiceClients<typeof services>` from
`@habitat-ai/sdk/service` maps each declared alias to its client. Keep
the keys inferred. If you use a dynamic key, check the client exists first.
Install the same SDK release in the topic and the app that consumes it.

When output depends on a flag, use the third argument of
`present(value, cli, { args, flags })`. The host passes the same parsed input
to the command and its presenter, so the command can return the same value
for every output format.

Choose how each command handles `--json`.

- Leave it undeclared to let the standard parser reject it before startup.
- Set [`enableJsonFlag: true`](https://oclif.io/docs/json/) for native Oclif output.
  Return an object such as `{ date }` from the effect. Oclif parses returned
  strings as JSON. Use `cli.log` for human output.
  Oclif silences it in JSON mode and renders the result or error itself.
  Before writing directly to stdout, check `cli.jsonEnabled()` so the CLI's
  scoped `CONTENT_TYPE=json` setting works too.
- For a custom format, declare `flags: { json: Flags.boolean() }` from
  `@oclif/core` and branch on `flags.json` in `present`. Leave native JSON
  output off so only your presenter writes the result.

Programmatic callers using `host.run` receive the value or the original
error without terminal presentation.

The isolated `@habitat-ai/sdk/plugins/server` entry exposes the public and
trusted-internal server plugin builders, their native oRPC implementers
and `useService(...)`. An internal plugin can
[share a listener with a built web app](http-services.md#serve-a-built-web-app-and-internal-rpc-on-one-port).
A public API can also
[accept browser WebSocket calls](websockets.md#call-a-service-over-a-browser-websocket).
Import `defineServerMcpPlugin`, `useService` and
`mcpHttpCaller` from `@habitat-ai/sdk/plugins/server/mcp`. Pair that
entry with `@habitat-ai/sdk/runtime/harnesses/mcp` to
[serve a service over MCP](mcp.md#serve-a-service-over-mcp). Choose
`stdio` for a trusted local launcher, `http` to open a listener or
[`http-handler` to reuse an existing listener](mcp.md#attach-mcp-to-an-existing-http-host).
Native `.handler(...)` remains the
synchronous and Promise terminal, while Effect-backed operations use the
official implementation-owned Effect-oRPC `.effect(...)` extension.
`@habitat-ai/sdk/plugins/server/effect` installs that official extension once
for the service implementation owner; it exports no Habitat runner or helper.

Use `defineServerLocalPlugin` from `@habitat-ai/sdk/plugins/server/local`
with `createLocalHarness` from `@habitat-ai/sdk/runtime/harnesses/local` to
[run a service when local state changes](local-triggers.md#run-a-service-when-local-state-changes).
A local-only app can build and run without Inngest. Install the matching
`inngest` peer if you use the native Inngest harness or its client types.

The isolated `@habitat-ai/sdk/plugins/async` entry exposes cold workflow,
schedule, and consumer plugin builders and declarations plus `useService(...)`.
`@habitat-ai/sdk/plugins/async/effect` exposes the cold async-step Effect
descriptor and the invocation-owned `stepEffect` bridge. These entries do not load Inngest or
construct native functions, clients, registration bundles, loaders, adapters,
harnesses, or dispatchers; those mechanics remain with later runtime owners.

The isolated `@habitat-ai/sdk/plugins/web` entry exposes the cold web app
projection builder and route projection contracts. Route-module loaders remain
lazy definition data and do not enter serializable projection facts. This entry
does not select a browser runtime or expose a router vendor, DOM mount protocol,
adapter, build executor, app composition, or native harness lifecycle. The
separate `@habitat-ai/sdk/plugins/web/effect` subpath declares request-time Effect bodies.

For a [Mac menu bar app](mac-menu.md), import `runMacMenu`, `macMenuResources`
and `packageMacMenu` from `@habitat-ai/sdk/runtime/harnesses/desktop`.
`runMacMenu` adds the stock Open command to an existing web entry.
Use `desktopMenubar` from `@habitat-ai/sdk/plugins/desktop` only when
composing your own host with `startApp`. It declares the same command
without starting a process or granting access to a service.

The app declarations, Effect, execution, and definition-owned `runtime/*` entries expose the
cold runtime-definition authoring contract. They declare app composition,
finite process catalogs, immutable launch identity, profiles, lazy Effects,
executable descriptors, resources, providers, observation records, and
runtime-carried schemas without starting a process or acquiring a resource.
`@habitat-ai/sdk/runtime/profiles` alone exposes cold provider selection.
`@habitat-ai/sdk/runtime/providers` exposes only `defineRuntimeProvider` plus
`ProviderBuildContext`, `RuntimeProvider`, `RuntimeProviderHealthDescriptor`,
and `RuntimeResourceMap`. `@habitat-ai/sdk/runtime/providers/effect` exposes
only `providerFx` plus `ProviderAcquire`, `ProviderEffectPlan`, `ProviderFx`,
`ProviderFxFacade`, and `ProviderRelease`. Both faces are cold and expose no
private witness/accessor, raw Effect/runtime primitive, runner, or alternate
plan constructor.

The isolated `@habitat-ai/sdk/runtime/derivation` entry is the sole public
derivation face. Its runtime surface is exactly `deriveRuntimeArtifacts`,
`PortableRuntimePlanArtifactSchema`, and
`decodePortableRuntimePlanArtifact`. Its twenty-six type-only exports describe
the input, normalized facts, derived plans and tables, portable artifact, and
findings. The facade directly projects the private owner and exposes no second
implementation or public derivation error API.

Compiler and bootgraph blueprints are inert policy assets, not public
JavaScript entries. The app terminal bundles the private runtime it needs
to start the selected process; neither compiler nor bootgraph is a public API.

The `@habitat-ai/sdk/telemetry` entry exposes the provider-neutral telemetry
contract, OpenTelemetry Node configuration and [`createRpcFetch` for native
oRPC links](observability.md#trace-an-http-call-between-two-processes). Habitat provisions
the selected provider once per process. It keeps acquisition, the lease,
exporter construction and instrumentation setup private.

The package also exports `habitat-pack.json`, files below `blueprints/*`, and
ordinary `package.json` metadata. The blueprint files are copied during the
build directly from the repository's canonical `.habitat/blueprints` tree;
there is no second tracked authority tree in this package.

## Share a calculation across hosts

A map preview and an offline game can import the same terrain recipe.
The package owns the rules and defaults. Each host supplies its inputs,
builds the entry it uses and checks the result. Keep an algorithm private
to a service when it only implements that service's operation. A preview
cannot authorize a write. The service checks current permissions.

For helpers and calculations under `packages/*`, set `blueprint = "package"`
in `habitat.toml`. [`package@3`](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/.habitat/blueprints/package/versions/3/skill.md)
allows a regular `README.md` beside `package.json`. To [ship LICENSE and
NOTICE](#ship-license-and-notice-with-a-package) from that root, use `package@4`.
Keep the same exports and proof selections when upgrading.

To check the README, run `bun pm pack --destination "$(mktemp -d)"` from
the package directory and inspect the printed archive. Keeping the archive
outside the package leaves its root clean.

If the workspace tracks reviewed policy, [review the selection](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/require-checks.md#review-a-manual-change-or-adopt-the-check)
and run `bun run check`.

Declare public entries in `package.json` through `exports`. For an
instance named `terrain`, run
`bunx habitat check --instance terrain` to check the shell. Verify the
actual import in each target host.

## Ship LICENSE and NOTICE with a package

`package_v3_structure` reports `unexpected-child` for `LICENSE` or `NOTICE`
beside `package.json`. To stay on `package@3`, stage the package and its
approved files outside the project before packing it.

To keep either or both files in the project, [select `package@4` for that owner](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/verify-workspace.md#change-one-owners-blueprint).
Use regular files with those exact names. Habitat checks entries visible
to Git and rejects directories or symlinks in place of either file. An
unrelated sibling such as `LICENSE.md` still fails the check.

**Check what Bun ships.** With `"files": ["dist"]` in `package.json`, Bun
1.5.0 included `LICENSE` and omitted `NOTICE`. To ship both, keep existing
entries and list both names, for example `"files": ["dist", "LICENSE", "NOTICE"]`.
From the directory you distribute, pack outside the project and compare
each file byte for byte. For a single file, use just that name in the loop.

```sh
(
  set -e
  out=$(mktemp -d "${TMPDIR:-/tmp}/package.XXXXXXXX")
  bun pm pack --destination "$out"
  for name in LICENSE NOTICE
  do
    tar -xOzf "$out"/*.tgz "package/$name" > "$out/$name"
    cmp "$name" "$out/$name"
  done
)
```

## Check a plugin package

If your plugin has its own Bun package and no more specific blueprint,
select version 2 of `plugin` in the project's `habitat.toml`. For example,
the `board` plugin can use the following manifest.

```toml
schemaVersion = 1
id = "board"
ownerProject = "@example/board"
blueprint = "plugin"
blueprintVersion = 2

[roots]
project = "plugins/web/app/board"

[selections]
```

Use the Nx project name for `ownerProject`. Keep `package.json`,
`project.json`, `src/` and `tsconfig.json` beside the manifest. Only
`AGENTS.md` is optional. Run `bunx habitat check --instance board` to
verify the layout. Bun resolves the package through the repository's
workspaces. The app still selects which plugins run.

Version 1 still excludes `package.json`.

For a CLI topic, select
[`plugin-cli-topic@3`](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/.habitat/blueprints/plugin-cli-topic/versions/3/skill.md).
You can move a command under `src/commands/calendar/events/` without
changing its ID. Update the imports and keep the descriptor in the topic's
`commands` array. If the workspace records reviewed rules, preview the
change with `bunx nx generate @habitat-ai/cli:review-policy --dry-run`.
Inspect the selection, repeat without `--dry-run` and run `bun run check`.

## Ownership boundary

The service, resources, concrete providers, runtime-schema adapter, and cold
runtime-definition, including plugin declarations, remain private workspace
implementation owners. The SDK bundles their code and
declarations behind its qualified public surfaces, so consumers install and
import only `@habitat-ai/sdk`; private package identities are not part of the
published runtime or type interface. Third-party libraries remain ordinary
dependencies.

The application profile selects the provider; the process owns acquisition and
release. A service or plugin does not install its own exporter, replace the
request runner, or decide when the process shuts down. The SDK is not a
workspace policy client, package manager, or retained store.

[habitat-pack.json](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/habitat-pack.json) groups each blueprint id with the
exact versions the SDK ships. Version 1 resolves from
`dist/blueprints/<id>/blueprint.toml`. Later versions resolve from
`dist/blueprints/<id>/versions/<version>/blueprint.toml`. The CLI reads
only the declared members and checks their identities and assets.

Protocol 2 adds the permitted locations once per kind. A `*` matches one
path segment. For example, a resource at `resources/words` and a provider at
`resources/words/providers/dictionary` each need their own `habitat.toml`.
The provider's `providers/*` root is relative to the resource. Their versions
remain independent. A tooling group grants no production location.

Upgrade the CLI and SDK together. Keep valid project manifests unchanged.
Run `habitat resolve --placement --json` to see location issues without
running the rule suite. Run `bun run check` to verify the workspace.

### Other blueprint guarantees

The selected SDK package owns each reusable definition, version, runner asset,
and its policy-pack provenance. A repository remains the authority for its own
`habitat.toml` instances and qualified overlays; installing the package does
not select an instance or create an application. The Habitat workspace's exact tracked
authoring copy is inert during resolution, while a different local definition
at the same identity is rejected as drift.
Each member path locates one immutable, complete definition and runner-asset
closure. A version neither inherits nor traverses assets from another version.

Habitat itself selects `runtime-schema@1` for its private schema adapter and
`terminal-sdk@1` for the public distribution. Using the SDK in an application
requires neither selection. Import the schema API from
`@habitat-ai/sdk/runtime/schema`.

`runtime-bootgraph@1` and `runtime-compiler@1` preserve their original private
structure closures. Their selected complete version-2 successors admit closed
owner-local TypeScript helper and proof subdirectories. Every compiler and
bootgraph version remains asset-only: membership creates no implementation
bundle, public face, or SDK source/build edge.
`runtime-definition@1` preserves the immutable original cold definition
closure. `runtime-definition@2` independently closes the provider-plan
authoring owner and its behavior proofs, without inheritance, fallback, or
cross-version assets. Selected `runtime-definition@3` preserves that contract
while admitting closed owner-local TypeScript helper and proof subdirectories.
`runtime-derivation@1` preserves the topology-only predecessor closure.
`runtime-derivation@2` independently closes the complete derivation owner and
its behavior proofs, without inheritance, fallback, or cross-version assets.
Selected `runtime-derivation@3` preserves those contracts with the same closed
helper and proof grammar. Every predecessor remains byte-immutable.

Each selected definition exposes only its required `project` anchor.
Source-specific structure scopes carry blueprint-owned `src/**` relative
paths; a caller-authored `source` binding is rejected as an unknown root role.
The SDK build copies and hashes thirteen blueprint directories through the manifest-listed
build inputs, including the private `runtime-substrate-effect@1` provisioning
law. SDK integration tests consume compiler, bootgraph and substrate source;
their test-source edges do not add production entrypoints or public APIs.

`resource@1`, `resource@2`, and `resource@3` include the provider-neutral Effect failure law
promoted from the Magic Migration evidence at commit
`8f40bdff34dde18680352a9b91ce7b953c385942`. Only its generic Grit semantics
ship. `resource@1` and `service@1` preserve their `habitat-cli-v0.5.13`
definition and runner-asset bytes. Their complete version-2 successors change
only version and rule identity plus Grit acquisition, narrowing subjects to the
declared `rootPatterns`; no instance or generated staging data is part of either
closure.
