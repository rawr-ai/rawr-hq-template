## Context

The full catalog already sees package manifests, live files and production source text. In one generated application, a `types` branch kept pointing to the approved module while `import` selected a fixture. Another private pattern selected a fixture under `bun`. Both operations returned the fixture value. The compiler and project graph alone did not identify either change.

## Goals / Non-Goals

Preserve the ownership requirement across a used local `#` mapping. Keep the author’s existing syntax and the catalog’s closed filesystem view. External package linking, inherited compiler paths, computed loads and generated output are separate questions. Do not run application code to discover its dependencies.

## Decisions

1. Use the [closest package scope](https://nodejs.org/api/packages.html#subpath-imports). An empty nested manifest stops lookup. Select the [exact key or most specific matching single-star key](https://nodejs.org/api/esm.html#resolution-algorithm-specification). An exact null blocks the fallback. Substitute the capture as literal text.
2. Check the reached key's local alternatives for a potentially emitted reference. Keep its type and implementation accountable, including Bun and default branches. TypeScript's type result can obscure the implementation. Checking every key would also reject maps used only in tests.
3. Use [TypeScript's type resolution](https://www.typescriptlang.org/docs/handbook/modules/reference.html#packagejson-imports-and-self-name-imports) for explicitly erased references. An inline type specifier can leave a side-effect import under [verbatim module syntax](https://www.typescriptlang.org/tsconfig/verbatimModuleSyntax.html). Keep external redirects outside the local lookup. A recursive alias made the installed compiler exhaust its stack, while Node 24 and Bun 1.5 did not load the target.
4. Reuse the same local address checks as relative imports, with the manifest as the path base and the source file as the diagnostic owner. Keep the compiler host closed. No additional reads, command or plugin are needed.
5. Keep the observed choices on each supported host. With `#*` and `#api*`, Node 24 selected the first for `#api` and Bun 1.5 selected the second. A trailing star permits an empty Bun capture. A static import in a CommonJS source can select `import` under Bun and `require` under TypeScript. Check both in that case. An import-equals declaration uses `require`.

## Risks / Trade-offs

The ownership rule covers local alternatives of the selected map, including branches a particular host skips. In an import with `node: { require: ... }` and an outer `default`, both Node and Bun continued to the default. The available `resolve-pkg-maps` and `resolve.exports` versions missed that case. Keep matching independent of runtime condition order and test it against real programs.

The check starts with the compiler's module references. For instance, TypeScript 5.9.3 reports an import-equals declaration in TypeScript source and a literal `require` call in JavaScript. It can omit ordinary calls to a function named `require` in TypeScript. A missing or external module remains the compiler or runtime's concern. A private map alone grants no permission to call another project's private source.
