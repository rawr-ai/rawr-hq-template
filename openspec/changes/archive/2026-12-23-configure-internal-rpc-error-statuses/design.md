## Context

The RPC codec in oRPC 2.0.0-beta.54 looks up the error code on its own
handler map, with a final fallback of 400. Passing a map replaces
`COMMON_ERROR_STATUSES`. A test limited to `BAD_REQUEST` would miss the
loss of 409 for `CONFLICT` and 500 for an unexpected failure.

## Goals / Non-Goals

One selected internal router can choose wire statuses without changing
the procedure, its error payload or the request scope. The consumer owns
the meaning of the code. This change introduces no endpoint registry,
public API mapping, per-procedure selector or alternative serializer.

## Decisions

1. Put the native option next to the internal route base. The final
   factory invocation resolves a configured declaration. At that point
   snapshot the supplied own enumerable entries, require integer HTTP
   errors from 400 through 599 and freeze the copy. Leave router creation
   until mounting. Carry the map in the selected source, outside portable
   projection facts.
2. Let the existing adapter overlay the supplied entries on the vendor
   defaults only when configured. Create a fresh map for each configured
   handler. Reuse its matcher, invocation interceptors and request context.
   Rewriting a response after dispatch or setting a process-wide table
   would either bypass the codec or leak choices between plugins.
3. Use an open string map. A code may originate in middleware and a router
   can contain lazy procedures. TypeScript can check authored keys against
   a named declaration locally with `satisfies`. Enumerating a router
   eagerly would violate cold selection and still miss handler errors.

## Risks / Trade-offs

- A typo is a valid string. Test the client-visible status and typed
  payload separately. The handler maps all occurrences of the same code,
  including undeclared ones. Use separate codes when meanings differ.
- An explicit entry may override a common status. Assert omission, a
  partial overlay and an explicit override on independent handlers.
- The open map is specific to the internal transport. Public OpenAPI
  responses also need to agree with their generated document.

## Migration Plan

Upgrade the matched SDK and CLI. Existing internal routers continue with
native defaults. Add the map only where the consumer has a status
contract. Removing the option restores stock behavior.
