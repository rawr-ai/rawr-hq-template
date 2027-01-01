# Upgrade a service with its callers

## Service authoring and oRPC upgrades

Run `bunx --no-install habitat resolve --json` from the governed workspace to see the rules
and remediation for the version selected in the service’s `habitat.toml`.

## Migrate a service and its consumers to version 11

Upgrade the CLI and SDK together. The CLI's Nx migration recognizes the
generated greeting on `service@5`, `service@8` and `service@9`. If you
selected `service@10` yourself or the migration reports a changed file,
keep your edits and follow the steps below. No released generator selected
version 10.

For a custom service, check every `sealService` call in `src/client.ts`,
including private dependencies and factory returns. Update the managed
clients with the SDK even if the owner still selects an old policy.

Use named value imports from `@habitat-ai/sdk/service` and call `sealService`
directly. Remove explicit type arguments from `defineService` so TypeScript
infers the dependencies from its input. Keep `router`, `defineService` and
`sealService` bound to their imports. If a factory takes a field named
`router`, destructure it as `{ router: host }` so `router` still refers to
the service’s final operations.

- For a full managed client, replace `{ contract, construct }` with
  `{ view: router }`. Use the completed private router after its last guard.
  Keep the definition, service ID, dependency bindings and any direct factory.
- For restricted clients, replace the contract subset and factory with
  [one inline view per client](author-service.md#give-managed-callers-different-operations).
  Move each selection into the call, preserving the original paths, for
  example `view: { greeting: { greet: router.greeting.greet } }`.
  Using the full router here would grant additional operations.
  Remove unused subset variables, constructor helpers and native imports.
  Keep `createRouterClient` if the direct factory still calls it.
- Move stable adaptations into `project` and caller snapshots into
  `captureInvocation` only [where needed](author-service.md#choose-who-calls-the-service).
  Delete the hand-built `withInvocation`, `clients.bind` and native options
  forwarding. Remove `ServiceClientAssembly` imports and references to
  `ServiceConstructorInput<D>["clients"]`. The projection receives only
  ready dependencies, scope and config. If the old constructor populated
  `provided`, move stable capabilities into `deps` and populate per-call
  values in middleware.

For versions 1–7, update public exports and callers together.

1. Keep `contract` inside the service. Remove exports of `contract`, `Contract`,
   the raw definition, routers, private schemas and module DTOs from
   `src/client.ts`. Remove alternate barrels and package entrypoints.
   [Type the direct caller’s options](author-service.md#type-the-options-for-a-direct-caller).
   For a host implementation,
   [name the required port](author-service.md#name-a-capability-the-host-supplies).
2. Call `useService(greetingService)` in a plugin or
   `serviceDep(greetingService)` in a sibling service. Let TypeScript infer
   the selection. For an exported plugin, [annotate the service map when needed](author-service.md#export-a-topic-another-package-can-typecheck)
   with `ServiceUse<typeof greetingService>`.

   Remove `ServiceContractOf` imports from `@habitat-ai/sdk/service`,
   `@habitat-ai/sdk/plugins/server` and `@habitat-ai/sdk/plugins/async`.
   The sealed handle no longer exposes `.contract`, `.definition` or
   `.construct`. Use `.serviceId` for identity. For a handle type `Play`,
   replace `ReturnType<Play["construct"]>` with
   `ServiceClients<{ play: ServiceUse<Play> }>["play"]`. Import both
   client types from `@habitat-ai/sdk/service`.

   For a direct caller, derive a result from the callable client.

   ```ts
   import type { Client } from "@fixture/greeting-service/client";

   type Greeting = Awaited<ReturnType<Client["greeting"]["greet"]>>;
   ```

3. Declare each transport's own input, output and errors. Select which
   fields to forward and which results to expose. Adding a private service
   field must not expand a caller's authority. If two owners share a value
   independently of the operation, import it through an explicit package
   interface. Keep service policy and persistence decisions with the owner.

#### Check the migration

Set `blueprintVersion = 11` in the service's `habitat.toml`. If the package
exports managed services, pin `@orpc/client` directly at the same exact
version as `@orpc/contract`. For a manually converted greeting, align the
SDK pins in the service, topic, resource and app, and the CLI pin in the app.
Refresh the lockfile with `bun install`.

Run `bunx --no-install habitat resolve --json`. If the workspace tracks
`scripts/habitat/required-policy.json`, run
`bunx nx generate @habitat-ai/cli:review-policy --dry-run`. Inspect each
changed owner and rule before repeating the command without `--dry-run`.

If Nx stopped for manual conversion, rerun the saved migration plan.
The greeting migration leaves a version 11 selection unchanged.
Build the service and typecheck callers
against the emitted declarations. Run `bunx nx run <project>:check` and `bunx --no-install habitat check --owner <project> --json`.
Confirm that `service_v11_client_lineage` and `service_v11_public_face` were
evaluated and passed. Call each restricted client without the other
provider and verify the expected operations and refusals. To roll back,
restore the prior CLI and SDK pins, lockfile, source, owner selections and
reviewed policy together.

A plain native `.handler(...)` needs no bridge import. For an Effect handler,
put `import "@habitat-ai/sdk/plugins/server/effect";` once in
`src/service/impl.ts` and author the operation with the patched native
`.effect(...)`. Do not import the underlying vendor extension or its runner
from the service. Use `bunx --no-install habitat check --owner <project> --json` and confirm the
selected bridge rule was evaluated (for example, `service_v11_effect_bridge`). The package includes the
[service@5 rule](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.3/.habitat/blueprints/service/versions/5/components/funnel/effect-bridge.md),
[service@6 rule](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.3/.habitat/blueprints/service/versions/6/components/funnel/effect-bridge.md),
[service@7 rule](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.3/.habitat/blueprints/service/versions/7/components/funnel/effect-bridge.md),
[service@8 rule](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.3/.habitat/blueprints/service/versions/8/components/funnel/effect-bridge.md),
[service@9 rule](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.3/.habitat/blueprints/service/versions/9/components/funnel/effect-bridge.md),
[service@10 rule](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.3/.habitat/blueprints/service/versions/10/components/funnel/effect-bridge.md)
and [service@11 rule](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.3/.habitat/blueprints/service/versions/11/components/funnel/effect-bridge.md).
