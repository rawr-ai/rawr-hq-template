## Context

An installed command and a package export can both turn a support file into production code. They have different permissions. A launcher belongs to an app. A package can also address another selected owner, such as a resource's independently loadable provider.

## Goals / Non-Goals

Reject direct source declarations that lack a production owner or enter that owner's test tree or build and test configuration. Preserve the narrower authority of individual kinds. Leave generated output, wildcard substitution, implicit files, indirect imports and transitive reachability to checks with evidence of actual resolution.

## Decisions

1. Read each package once in the existing placement decision. Keep command registration rules unchanged. Check export declarations on the root and in production locations, including a reserved root whose selection disappeared. A standalone tool package can keep internal exports. A root package cannot promote them.
2. Inspect each concrete source address that the manifest declares. [Node exports](https://nodejs.org/api/packages.html#conditional-exports), [Bun builds](https://bun.com/docs/runtime/module-resolution) and [TypeScript](https://www.typescriptlang.org/docs/handbook/modules/reference.html#packagejson-exports) can select different destinations. A browser, type or custom condition deserves the same ownership check even if today's host skips it. An explicit fallback also declares a destination. A null value declares none. This policy makes no prediction about which condition runs.
3. Reuse the closest selection, its placement and package provenance. Reject intervening tool owners. Let the existing service rule enforce its sole client address, including private code under a valid service owner. Retain independent provider modules used for small commands. A barrel import would load unrelated code.
4. Check the destination after resolving the declaration against the manifest directory. A parent-relative `main` can expose a file outside the package. Reject paths outside the workspace. For exports, decode the URL path without its query or fragment. When the file list has no exact match, check whether the file exists. A directory link or case variant can still load a real file. An absent `worker.js` beside `worker.ts` requires a loader-specific decision beyond this check.

## Risks / Trade-offs

A declaration can be stricter than one runtime's resolution. Authors can remove a dormant entry or move the code to its production owner. The catalog observes source directly. A built tree appearing or disappearing under `dist/` must not change this decision. A passing result alone cannot certify the package contents. Consumer reachability checks remain necessary.
