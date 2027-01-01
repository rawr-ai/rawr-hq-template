## Context

In the generated Greeting app, `src/uses-fixture.ts` imports `./lib` for its side effects. The directory holds only a package manifest. TypeScript reads `../api.d.ts` through `types`. Bun can load either `../public.ts` or `../../test/index.ts` through `main`. Changing just that field changes the implementation while the compiler result and the Nx project graph stay the same.

## Goals / Non-Goals

Apply the existing production ownership rule to both destinations of an observed literal relative reference. Keep package exports, private imports, compiler aliases and project discovery on their existing paths. Do not execute workspace modules, infer unused bindings or simulate a general bundler.

## Decisions

1. Keep the compiler's result. A public implementation can still depend on a private declaration. Collect a distinct local runtime destination for a value reference and let the existing ownership check report each destination once. Explicitly type-only statements and nonempty lists made entirely of inline type specifiers without a default binding need only the compiler. Empty lists can still load code.
2. Select a file before considering a directory unless the request ends in a slash. Read the directory's observed manifest even if it has no index. Follow the [Bun directory lookup](https://github.com/oven-sh/bun/blob/9749a871ac9f4fec0bc51eea60116890314e5e37/src/resolver/resolver.rs#L5025-L5186) for a package entry and its fallback. A usable `main` wins. In the tested runtime a usable `module` with no `main` can yield to a package index. With an explicit missing `main`, the same `module` wins. Looking at every entry would flag dormant test support. Dropping only the manifest guard would miss the manifest-only example.
3. Use the same closed inventory as the compiler observation. Native resolution against the host disk could see ignored paths, installed dependencies or stale output. Run Bun independently in the test fixture to establish which source executes.

## Risks / Trade-offs

Runtime search order can change. Keep precedence cases close to the lookup and run the public → test → public sequence on the pinned Bun with one warm workspace. A consumer with a newly reported crossing can point its runtime entry into production or move the caller into tests. Unresolved imports remain a job for the compiler and runtime.
