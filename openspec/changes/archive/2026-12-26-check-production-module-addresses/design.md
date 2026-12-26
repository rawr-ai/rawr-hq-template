## Context

Production code can address a reviewed test or tool without changing that file or its owner. The full check already has live filenames, Git visibility, canonical package metadata and the nearest selected project. No extra filesystem traversal is necessary.

## Goals / Non-Goals

Preserve the ownership verdict when a caller adds a query, percent-encodes a filename or exposes the same source through an export pattern. Keep package names, inherited path mappings, computed imports and provenance of compiled files as separate questions. Never run consumer code to discover a dependency.

## Decisions

1. Preserve TypeScript's result and the literal address. [Node ESM](https://nodejs.org/api/esm.html#urls) uses URLs. Check the pathname after dropping the query and fragment, decoding once. An encoded slash cannot introduce a path segment. [Bun loaders](https://bun.com/docs/runtime/module-resolution) also handle queries such as `?worker`. Resolve a query-free Bun request using the existing closed host. Keep the original spelling in a diagnostic.
2. [Node export patterns](https://nodejs.org/api/packages.html#subpath-patterns) are statically enumerable. Match package-relative files with the target's literal segments. Every star in the target uses the same capture. Node requires a nonempty capture. Bun 1.5 also resolves an empty capture when the key ends in a star. For example, `./doc/*` mapped to `./test/doc/*.mjs` loads `./test/doc/.mjs` through `doc/`. Split before decoding so an encoded star stays literal. Only a subpath pattern enables substitution.
3. Inspect the declared alternatives, as with conditional exports. A null target contributes no file. On Node 24.19 and Bun 1.5, `"./doc/x": null` blocked `doc/x` but the adjacent pattern still loaded the same file through `doc/%78`. Require an export pattern that only covers production source.
4. Check the installed Bun runtime's file substitutions separately from compiler behavior. With the JavaScript file absent, Bun 1.5 loaded `.ts`, `.tsx` and `.mts` for `.js` or `.jsx`, `.mts` for `.mjs` and `.cts` for `.cjs`. Keep this decision in one place. The last pair differs from the general Bun guide. Repeat the import probes on upgrades.
5. Normalize repeated path separators before matching. Bun 1.5 also probed extensions for a pattern such as `./pairs/*-*` or `./dir/*/run` when the exact file was absent. Import and require chose different siblings, so check each possible source sibling. The fixed extensionless target in the same experiment did not resolve.

## Risks / Trade-offs

A pattern can cover files its author intended to keep private. Narrow the declaration to a production subtree. Keep ignored output directories out of the verdict even when warm. The check establishes ownership of observed source, and cannot promise that every loader will select it.
