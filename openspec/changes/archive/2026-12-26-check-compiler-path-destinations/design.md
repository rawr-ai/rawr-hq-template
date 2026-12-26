## Context

A package-shaped import can be a workspace path. The current inventory already contains production text and file names. A second filesystem scan or executing the application's plugins would change the trust boundary of a check.

## Goals / Non-Goals

Use the declaring configuration's directory and TypeScript's precedence for names the source uses. Keep ordinary dependencies, unused aliases and empty workspaces legal. Do not infer the compiler command for every build target, load third-party configuration packages or claim arbitrary loader parity.

## Decisions

- Discover the closest `tsconfig.json` for production callers. Follow its local relative bases within the live workspace. Read each canonical configuration at most once per observation. A linked or ignored configuration cannot supply ownership evidence.
- Use TypeScript's config parser on this finite set. Keep the original compiler options carrying the base of inherited mappings. Do not let config plugins, output folders or includes select new inputs to the check.
- Apply TypeScript's module resolver to non-relative names when there are local lookup settings. Use the existing ownership decision for the resulting file. If a value reference selects a declaration, also qualify the implementation that can be selected without declarations. Preserve the existing treatment of package-private runtime alternatives.
- Keep errors in user-controlled configuration within the ordinary report. The compiler remains responsible for type correctness, dependency resolution and unrelated configuration diagnostics.

## Risks / Trade-offs

In TypeScript 5.9.3, copying only `paths` from a base changed its meaning when the base lived in another directory. A malformed substitution could also throw on use. The validation cases exercise both. Bun 1.5.0 selected a later implementation where TypeScript accepted a declaration. A type-only reference has no such runtime dependency.

See [TypeScript module resolution](https://www.typescriptlang.org/docs/handbook/modules/reference.html#paths), [configuration inheritance](https://www.typescriptlang.org/tsconfig/extends.html) and [Bun module resolution](https://bun.com/docs/runtime/module-resolution).
