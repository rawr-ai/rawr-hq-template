# Service Packages Router

## Purpose

- Host reusable domain capabilities behind sealed oRPC contracts and public
  clients.

## Scope

- Applies to `services/**`; inherit the
  [Habitat repository router](../AGENTS.md).
- A service package owns one domain capability suite and its private modules,
  policy, persistence semantics, and implementation.

## Boundaries

- Services are sealed. Consumers use the public client face and never reach
  into `src/service/**` for contracts, schemas, DTOs, entities, errors, stores,
  or routers.
- A service owns domain decisions and state transitions, not transport,
  workflow identity, provider construction, or runtime mounting.
- Ready outside capabilities enter through root context. Named middleware may
  derive, guard, enrich, or project from them. Root middleware is a direct leaf
  set attached in `impl.ts`; input-independent module policy attaches in
  `module.ts`, input-independent group policy at its grouped router leaf, and
  validated-input policy at each consuming procedure after its schema. Each
  module terminally curates the smallest operation vocabulary it needs.
- Service-root entities own cross-module identity and invariants. Module
  entities remain subdomain-specific. DTOs project boundary exchanges; the
  optional root database owns migrations, physical mappings, and private
  stores.
- Expected public failures belong to the owning oRPC contract and cross the
  operation boundary through native error constructors.

## Behavior

- A service validates caller intent, applies domain policy, coordinates ready
  capabilities, and returns only its declared results and failures.

## Concepts

- A **service** owns one capability suite. A **module** owns one subdomain. An
  **entity** carries domain identity and lifecycle. A **DTO** projects a
  boundary exchange. A **store** privately realizes persistence.
- Awkward service composition triggers an ownership check for a hidden neutral
  resource, sibling domain service, exposure plugin, or runtime application
  concern. Size alone does not trigger extraction.

## Flow

- Host resources descend through base context, root middleware, a configured
  module branch, optional module middleware, terminal curation, and the
  operation handler. Contract leaves ascend through their directory index.
  Router leaves ascend through the module-root `router.ts`, which is the
  module's sole router composition face.

## Interfaces

- From `service@8`, publish calls through `./client`. Keep the oRPC contract,
  schemas and router private. Declare a sibling through `serviceDep` or select a
  service from a plugin through `useService`. Infer caller types from the client.
- From `service@11`, give each managed service its own ID and dependencies.
  Use `sealService(definition, { view: router })` for the complete router.
  For a restricted client, list the final procedures inline at their original
  paths in every seal, including private ones. Test an allowed call, an
  omitted call that reaches no handler and another allowed call through
  the same managed client.
- Use `project` to adapt ready dependencies, scope or config once per binding.
  Use `captureInvocation` to retain validated caller values synchronously
  when necessary. Keep authorization in the service, current on every call.
  The SDK builds the managed client. Keep a direct native factory only when
  standalone callers use it.
- Each projection owns its own request and response. Do not copy another
  owner's procedure tree or extract fields from its schemas. Choose a package
  only for a value with independent meaning shared by both owners.
- If a host must implement a service-owned port, import its type by name
  from `./service/model/ports/index.js` and use `export type { Port }` in
  `client.ts`. The sealed factory must require it as a parameter or a callback
  result. Give the port its own vocabulary so procedure DTOs can change
  independently. Use an existing resource or protocol owner when it already
  defines the requirement.

## Routing

- Read the service's `habitat.toml` first. From the repository root,
  `habitat resolve --json` reports the selected rules and their remediation.
- [Customize a generated service](../docs/product/sdk/author-service.md#customize-a-generated-service)
  or [migrate a service with its callers](../docs/product/sdk/upgrade-services.md#migrate-a-service-and-its-consumers-to-version-11).
  Services on version 11 can [switch to version 12](../docs/product/sdk/upgrade-services.md#select-service-version-12-for-one-owner) without source changes.
  The unversioned service README and skill describe the frozen version 1.
- [[../.habitat/AUTHORITY|Habitat authority]]

## Validation

- Use the owning Nx project's `check` and behavior tests. Habitat owns
  topology and source relations; TypeScript owns context and router types;
  tests own runtime behavior.
