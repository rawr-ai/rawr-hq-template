# Habitat Authority Boundary

Habitat owns the reusable constitutional law in this directory and the generic
machinery that admits and executes it. Repositories own concrete instances and
qualified overlays. Evaluation does not invent architecture or product
behavior.

[[AUTHORITY-ONTOLOGY|The authority ontology]] defines blueprints, rule packets,
instances, capabilities, niches, and rule applications.
[[BLUEPRINT-COMPOSITION|Blueprint composition]] explains how one blueprint
keeps readable internal layers without multiplying runtime concepts.

## Definition Law

A blueprint defines one constructible kind. One selected instance names one
blueprint and version through one blueprint-owned `habitat.toml`.

The blueprint root owns its identity, instance grammar, one complete positive
`structure.toml`, and a sorted set of ordinary rules. Context-bearing authoring
directories may group focused rule packets, but they add no schema object,
manifest, instance, project, application, target, or merge behavior.

The policy pack preserves every declared definition and runner asset at its
recursive relative path. Catalog resolution rejects missing, escaping,
wrong-kind, or drifted assets before evaluation. Nx projects rule applications
onto the admitted owner; it does not reinterpret policy.

## Evaluator Law

Habitat structure owns positive filesystem topology and closure. Grit owns
small parser-visible source relations over bounded subjects. TypeScript owns
inference, assignability, contract compatibility, and unused source. Nx owns
project identity, cross-project edges, scheduling, and cache. Behavior tests
own runtime outcomes, ordering, lifetime, and failure mapping.

No Habitat rule reparses source through a custom runner, simulates TypeScript,
or expands into a second model of the whole kind. No structural or source law
is recreated in ESLint or a phase script.

## Kind Boundaries

`package@1` retains its product-free support contract. `package@2` owns the
same closed shell for reusable support and independently usable product
calculations. A calculation may define its own rules and defaults and
evaluate them deterministically over supplied inputs. Publishing it grants
no authority to admit a request, commit a result or acquire a resource.

The package declares its public entries in `package.json` through `exports`.
Habitat checks the selected structure and static source ownership. Each
host verifies the implementation it actually loads and owns its effects.
A service checks current authority before accepting a result, even when
a caller already evaluated the same calculation.

`package@3` admits an optional regular `README.md` beside the manifest.
`package@4` also admits `LICENSE` and `NOTICE` as independent optional
regular files. The package author verifies what the published archive
contains. The project root remains closed to other undeclared siblings.

`app@3` checks the named SDK import and its local call for each file role.
The location determines the role. A profile named `runtime/profiles/web.ts`
can select providers. A root `web.ts` is an entrypoint and leaves provider
selection to the profile.

`plugin-cli-topic@3` lets the command root and each nested group contain
command files, groups or both. Each branch in the source inventory must
lead to a regular `.ts` file with a valid name.
The topic still registers the commands and their explicit IDs. Moving a
file does not add a command, change an ID or select a different host.

`resource` owns a provider-neutral runtime capability contract.
`provider` owns one concrete realization. `service` owns a request-bound
domain capability and its public client. `plugin` projects capabilities into
a runtime surface. `app` selects and composes one product. Narrower kinds
add only their own role law.

Capabilities are additive facets across admitted kinds. Niches are governed
communities of admitted instances. Reserved blueprint relations may later
compose independently constructible kinds; none is activated in this release.

## Service Kind

A service is a narrowing capability funnel:

```text
application context
  -> service base
    -> service middleware
      -> module context
        -> procedure handler
```

Contracts and routers compose upward. Context and ready capabilities flow
downward. The service root owns its public client, complete base context,
aggregate contract, one implementation lineage, aggregate router, and fixed
spine. Modules own domain branches and curate the context used by their
procedure handlers. Router leaves are procedure-authoring sites. Model law
stays with its nearest semantic owner.

Starting with `service@8`, the service publishes a callable client and may
publish a sealed reference for managed selection. The oRPC contract, its
aggregate type, module schemas and router stay inside the service. The client
lineage rule checks authored exports. A service can name a port the host
must supply to its factory, directly or as a callback result. The service
owns that port. A separate protocol owner publishes its own types. The public face rule closes package
subpaths. The SDK owns the shape and identity of the reference. Earlier
packets retain their original requirements for consumers pinned to them.

From `service@9`, one package can publish distinct complete services.
Each restricted service uses one private selection of router procedures for
both its contract and its native client. The blueprint checks that each
procedure keeps its original path. The application tests which operations
each caller should receive. The service authorizes each call.

Optional persistence remains service-owned and closed around migrations,
physical schema, stores, and root middleware projection. Modules consume the
resulting capabilities through context; they do not reach into database or
provider implementation.

oRPC owns contracts, implementers, middleware, handlers, clients, and
request-scoped context semantics. TypeBox reaches oRPC through the one Habitat
Standard Schema bridge. The official Effect-oRPC bridge owns Effect procedure
execution and its Promise boundary. Applications select providers and acquire
resources; plugins and apps own transport projection and orchestration.

Service law asserts positive topology and small adjacent relations. It does
not enumerate hostile syntax, acquire providers, author a second Effect
terminal, or promote module matter for access convenience.

## Repository Overlays

Rules under `.habitat/overlays` are qualified repository constraints rather
than reusable blueprint law. They may select exact owner-local inventory, but
cannot duplicate, weaken, or replace generic kind law.

A [repository source scope](../docs/product/cli/source-placement.md#declare-a-repository-tool-or-test)
names an exact file or the required direct files of a closed directory.
It grants no production location, package entry or application dependency.
An import, coverage pattern or Grit selection cannot add members.

A [private application scope](../docs/product/cli/source-placement.md#declare-private-application-source)
in a version-three local structure document binds an exact source set to one
native application outside selected and reserved locations. A closed scope
requires each direct file. An open scope lists every source module below
the application’s `src` directory in `members`. Both keep the files private
and leave activation to the host. The full workspace verifier checks the
application and each member’s closest project against the existing Nx graph.
The host verifies its selected artifacts.

## Current Realization

`runtime-process-runtime@1` closes the private package-less owner for consumer
resource access, service binding and process execution. Native bridge execution
stays vendor-owned, resource acquisition stays substrate-owned, and raw process
handles do not enter consumer projections. Its blueprint package carriage adds
no public lifecycle API.

The [protocol-2 SDK pack](../packages/core/sdk/habitat-pack.json) declares
the exact versions and authorized locations for each kind. A project at
an authorized root still needs its own selection. Existing versions remain
immutable for exact existing selections. `runtime-definition@1` preserves the
original cold private owner.
`runtime-definition@2` independently closes the provider-plan authoring owner
and its behavior proofs without inheritance, fallback, or cross-version asset
traversal. The selected `runtime-definition@3` independently preserves that
cold contract with closed owner-local TypeScript helper and proof
subdirectories. None creates `app@2`, a live runtime, or a native host.
The version-2 resource and service definitions are complete acquisition
successors with the same semantic law and structure, narrower declared
`rootPatterns`, and their own recursive package closure and installed-consumer
proof. Retained Habitat owners select the successors explicitly; no
inheritance, fallback, component engine, or relation engine is part of this
gate.
`runtime-derivation@1` preserves the immutable topology-only predecessor.
`runtime-derivation@2` independently closes the complete private runtime-
derivation owner and its behavior proofs; it neither inherits nor traverses
the version-1 closure. The selected `runtime-derivation@3` preserves those
contracts with a closed owner-local TypeScript helper and proof grammar.
`runtime-bootgraph@1` remains the immutable original package-less ordering
closure; the selected complete `runtime-bootgraph@2` admits private helper and
proof subdirectories. SDK carriage is policy-asset assembly only: it bundles no
bootgraph implementation and creates neither an SDK-to-bootgraph source/build
edge nor a public bootgraph face.
`runtime-substrate-effect@1` closes the private native Effect provisioning
owner and its owner-local TypeScript proof grammar. Its package carriage does
not create a public runtime API.

`runtime-compiler@1` remains the immutable original package-less compiler
closure; the selected complete `runtime-compiler@2` admits private helper and
proof subdirectories. SDK carriage is policy-asset assembly only: it bundles no compiler
implementation and creates neither an SDK-to-compiler source/build edge nor a
public compiler face.
`service@3` preserves the complete version-2 service shape and acquisition but
selects the terminal SDK's side-effect-only official Effect-oRPC bootstrap.
SDK-internal services that would create a reverse dependency remain on their
already-selected earlier version and direct vendor bootstrap.

See [[README|the Habitat policy index]], [[AUTHORITY-ONTOLOGY|the authority
ontology]], [[BLUEPRINT-COMPOSITION|blueprint composition]], and
[[../docs/system/HABITAT_RUNTIME_REALIZATION|the runtime realization
specification]].
