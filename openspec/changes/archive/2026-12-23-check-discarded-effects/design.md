## Context

The platform builds packages with TypeScript 5.9.3. Project typechecks
protect their own module settings and public declarations. A separate
question crosses those boundaries. Can an author discard a perfectly valid
Effect and still pass the repository check?

## Decision

Use the [Effect v4 language service](https://effect.website/docs/v4/getting-started/devtools/)
through the [direct compiler and server commands](https://github.com/Effect-TS/tsgo/blob/%40effect%2Ftsgo%400.79.0/README.md#run-the-patched-tools-without-patching).
One development dependency supplies both. The workspace keeps its existing
TypeScript binary and compiler API. A second TypeScript installation aliased
into the root changed which binary Bun selected. An editor plugin alone left
the same mistake undetected in pre-push.

The root TypeScript project gives the language server a home for scripts,
fixtures and tests that lack an owning editor project. Individual projects
inherit the same plugin configuration. A second config used only by the
command left an unsaved telemetry test outside the editor check.

```text
Editor with Effect language server      Nx project check
                 |                           |
           applicable config       shared diagnostics task
                 |                    after declarations
                 |                           |
                 +--- tsconfig.base.json ----+
                           |
                    Effect diagnostics
```

## What a pass proves

A successful scan must include the eligible files and resolve the SDK call.
A scan that listed every file still lost the diagnostic when an SDK
declaration disappeared. Use the existing declaration builds and track their
outputs in the task cache. TypeScript sources, manifests, compiler configs,
Bun settings and the lockfile also contribute to that cache.

Exercise both halves of the activation test through the installed compiler.
A discarded SDK Effect must fail with the expected diagnostic. Returning
that Effect must pass. The positive control rules out mistaking an unresolved
import or syntax error for a successful refusal.

Only the diagnostics command sets `--checkers 1`. This pins the
[type-checking order](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
for the shared project. With the same declarations, both stock TypeScript
7.1.2 and the Effect build reported TS2315 on Inngest's generic
`GetFunctionInput` with four checkers and accepted it with one. Recheck
that control when updating the compiler. Leave the language server arguments
and Nx parallelism unchanged.

The native compiler no longer accepts the legacy `baseUrl` option. Both
workspace aliases resolve explicitly relative to the base config. Owner
builds and installed declaration tests protect the public import paths.

## Trade-offs

One shared task checks more than a single changed package. It also analyzes
tests outside package configs and reuses each build through the same Nx graph.
The direct compiler checks the full platform in seconds after declarations
are available. A second scheduler or a second build system would add work.

The platform intentionally uses native Effect integrations marked unstable.
List the modules that are already part of those integrations. Restrict the
three experimental MCP client exports to the two files exercising that
client. Keep warnings visible for other uses and keep the native default
severities.

## Adoption

The change is reversible by removing the task and the development dependency
together. Package authoring and emitted APIs continue to use the established
project compilers. A consumer may own its root configuration, an empty
workspace or a graph of references. Qualify that separate preset and
migration contract with installed packages before distributing it.
