## Context

Habitat seals a declaration, an oRPC contract and a constructor together so
the process can select and bind one implementation. A plugin needs the
resulting calls. A second service needs the same calls under a named
dependency. Neither needs the producer's procedure tree.

The previous blueprint required exporting that tree. The SDK exposed it a
second time on the sealed value and through type helpers. Merely deleting a
named export would leave both escape paths.

## Goals / Non-Goals

Keep native oRPC authorship and direct in-process clients. Keep managed
dependencies, invocation requirements, result inference and typed errors.
Make the service's implementation choices private. Leave application routes,
authorization, durable records and any shared domain vocabulary with their
respective owners. This change creates no transport or persistence framework.

## Decisions

1. Keep the exact producer inputs behind the selected service reference.
   Carry the callable shape through selection. Runtime owners must be able to
   retain the original declaration, contract and constructor by identity.
   Check contract presence when sealing. A name or serialized graph cannot
   recreate the join. A consumer cannot retrieve the contract by selecting
   the service, indexing a generic parameter or reading a handle property.
2. Keep the single client subpath. Check authored client exports in the new
   service packet. Pair source checks with runtime and declaration tests on
   installed artifacts. A source pattern cannot prove arbitrary TypeScript
   data flow. Preserve prior versions as historical contracts.
3. Keep each caller responsible for what it actually promises. A plugin
   declares its own operation and maps the fields it exposes. A service
   declares a dependency and calls its client. A value belongs in a package
   only when its semantics and evolution are independently shared. An
   identical field list is insufficient evidence.
4. One owner enforces each domain rule. A typed call needs no extra admission
   pass. Where a native host returns unknown data, a narrow decoder can
   validate the result with the owner's existing schema without handing that
   schema to a caller. Catalog's Oclif result is such a boundary.
5. A service can tell a host which interface to implement. Admit an explicit
   type-only export tied to an input of the selected factory or a callback
   result. An adapter bundle can name its members by indexed access. Keep
   the actual operation DTOs and implementation private. Grit checks the
   syntax in the client. TypeScript checks compatibility, and review checks
   whether the port can evolve independently from private operations.

## Release and adoption

The platform checks placement with the installed CLI and its released SDK
inventory. A locally defined version can pass every focused rule and still
lack authority to own a production project. Keep that independent check.
A producer that rewrites a released packet and builds a matching copy can
otherwise accept its own change.

1. Release the SDK and CLI together with the new packet, opaque service
   handles, client-only callers and generated examples. The existing private
   workspace services stay on their released selections for this step.
   Those selections still require a named contract. No caller needs it.
2. Once the installed pair includes the new packet, adopt it in the platform
   and move all three workspace services to `service@8`. Remove their
   aggregate exports and check the exact client surfaces. Run the installed
   placement check and the full repository graph on that combination.

## Risks / Trade-offs

- A previously working contract import breaks. Upgrade SDK, CLI, service
  selection, generated examples and consumers together. Preserve old pins
  until the caller migration is ready. Roll back the pair together.
- A private reference may lose identity across bundled entrypoints. Test a
  packed producer, a plugin and a transitive dependency through execution and
  shutdown. Reject copied handles before acquiring resources.
- A declaration may accidentally expose the contract even when runtime
  keys are clean. Compile positive calls and negative extraction cases.
  Avoid using the spelling of a private type in declaration output as the test.
- An independently changing operation can invalidate historical records
  if another owner treats a live result schema as its storage format.
  The record owner controls historical decoding and recovery.
