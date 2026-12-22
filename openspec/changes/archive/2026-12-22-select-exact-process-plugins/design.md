## Context

An app says which plugins belong together. A process says which of them run
together. An entrypoint pairs that process with the app and a profile.
An MCP host can then require a single selected catalogue before provisioning.

```text
one app
  calendar/reader ─┐
  calendar/writer ─┼─ process roles + optional exact identities
  reports API ─────┘           │
                              ├─ reader → read service → reader provider
                              ├─ writer → edit service → writer provider
                              └─ viewer → reports API
```

Each line describes a different launch. A role describes the kind of work.
Two occurrences can share the same role, surface, capability and plugin ID.

## Goals / Non-Goals

Give an author an explicit, cold subset for each process and preserve the
option to select a whole role. Declare only identities. Keep the existing
registration, harness and client contracts. Request authorization and excluding
static imports from distributed code require their own evidence.

## Decisions

1. **Select by the existing identity.** `pluginIdentities` contains records
   with `pluginId` and an optional `instance`. Missing instance means the
   unnamed occurrence only. Omitted selection uses the existing role union.
   An empty array selects zero plugin roots. Explicit process requirements,
   declared roles and harness validation still apply.
2. **Keep selection cold.** The process catalogue infers IDs and roles
   while TypeScript checks inline fields against the public contract.
   Catalogue construction and direct derivation share one closed process
   schema. Its role and identity definitions also describe the portable
   topology. Preserve operational resource references. Copy and freeze
   both identity fields and the array. At derivation, match each identity to exactly
   one app member before checking its role. Preserve the existing tuple
   collision rule. Reversing selector order must not alter the result.
3. **Resolve once.** Use one private operation for the normalized topology
   and its selected executable definitions. The public topology view contains
   only data. Preserve the full app for membership checks such as a selected
   server dispatching to a declared workflow that another process runs.
4. **Prove the exclusion at its owner.** A process with no writer provider can
   still start the reader. Starting the writer with that profile must fail.
   A reader listing and a direct write attempt test different things.

A role alone cannot distinguish these roots. Filtering at the harness would
still prepare unselected providers. Passing executable definitions through
the process catalogue would tie a shared selection record to their imports.
Slicing the app itself would erase valid cross-process references.

## Risks / Trade-offs

A role-only process can run more members than an author intended. Check
both discovery and direct calls. An imported module may still evaluate
before selection.

## Migration Plan

Before 1.0 the current released CLI and SDK move together. Update consumer
pins and lockfiles with Bun. Typecheck the process catalogue, compare
its inventory with the intended tools and resources and exercise both
allowed and excluded operations. Keep a tested deployment artifact for
rollback. Dropping the selector alone can widen execution.

## Open Questions

None for the execution boundary. Artifact contents and request permissions
remain separate work.
