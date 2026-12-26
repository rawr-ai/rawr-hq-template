## Context

The catalog decides whether a concrete source address belongs to a selected production project. An import from that source can still reach a test or an unrelated root file. Within one project, Nx sees the same owner on both sides. A type reference written with a JavaScript extension can select a TypeScript declaration. A path comparison alone would miss it.

## Goals / Non-Goals

Apply the existing production ownership decision to relative source references. Report positive evidence. Leave project dependency direction with Nx, lexical source rules with Grit, and type validity with the consumer's TypeScript check.

## Decisions

1. Use the CLI's pinned [TypeScript compiler](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API) and the Habitat preset's bundler resolution. Supply a closed host with production source text, workspace filenames and canonical package metadata. With [noResolve](https://www.typescriptlang.org/tsconfig/noResolve.html) the compiler still asks about imports but does not add the destinations to the program. Preserve the mode of each reference. Use compiler reference metadata for relative triple-slash paths and types.
2. Check the compiler destination and any distinct exact source address written by the author. [Extension substitution](https://www.typescriptlang.org/docs/handbook/modules/reference.html#file-extension-substitution) can select a TypeScript file beside an actual JavaScript implementation. A declaration that supplies types cannot establish the runtime file's permission.
3. Start from all selected production files, including helpers without callers. Apply the same nearest-owner and project-support decision used for package entries. A helper that imports a test fails at that import. The test may still import the helper. Keep working across independent provider and resource selections. Use the existing Git observation and existing uncached full checks.

## Risks / Trade-offs

An adjacent `package.json` can point a directory import to a declaration in test support or away from an unused test index. Supply this metadata to the resolver without selecting the directory as a new project. A triple-slash path can omit the extension but cannot select a directory index. Resolve relative to the real workspace root so absolute paths do not acquire a local meaning from a synthetic root.

This is a bounded source check. It cannot establish the full set of inputs loaded in every deployment or account for arbitrary compiler settings. A missing compiler destination can mean a generated file or a non-code asset. Preserve native checks and investigate runtime-only loads separately. Never load a workspace plugin, run a build, execute a module or search outside the inventory to improve this observation.
