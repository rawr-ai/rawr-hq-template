## Context

The generated words resource uses a local TypeScript build. Its contract and its
provider have different production owners. Adding a compiled private test to one
condition on the contract export passed both full checks. The native compiler
emitted the file and Bun loaded it with the browser condition. A clean checkout
made the same ownership decision as a warm one.

## Goals / Non-Goals

Follow this declaration to the source that occupies its address. Preserve the
independent provider, the private test and the ordinary repair path. Leave actual
file inclusion, runtime loading, renamed bundles and package contents to native
build and installation checks.

## Decisions

Use the existing declaration walk and the catalog's single source observation.
An ordinary local tsc build with explicit source and output directories describes
a stable address. Use TypeScript's public output naming API over observed paths.
Read local relative bases with the existing closed compiler host. Keep normal
module resolution independent of the build configuration.

A [source root](https://www.typescriptlang.org/tsconfig/rootDir.html) fixes the
relative layout. It does not establish membership in the program. Account for
[separate declaration output](https://www.typescriptlang.org/tsconfig/declarationDir.html)
and the compiler's actual extensions. The projected file name identifies a
source address. Each candidate needs the same nearest-owner decision as a
direct source entry. If no candidate qualifies, report the declaration once.
An unused sibling next to a private test must not make the export acceptable.

Nx schedules the existing workspace check. A Grit match on a string in one
manifest cannot resolve inherited compiler options or the selected owner in
another project. A second walk, watcher or build inside placement would make an
ordinary policy decision depend on a different source snapshot.

## Risks / Trade-offs

A guessed source root can change when another import enters the program. A
bundler can map a name to an unrelated input. Skip inference for these cases
and for disabled outputs. Keep a nested output directory from feeding its
own files back into the projection. If eligible and ineligible sources
share an address, use the native package to settle which one ships.
Keep command ownership unchanged.
