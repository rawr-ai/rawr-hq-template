# Runtime Schema Owner (`runtime-schema`)

## Purpose

- Own Habitat's product-free TypeBox adaptation for runtime-carried values,
  Standard Schema validation, and JSON Schema projection.

## Scope

- Applies to `packages/core/runtime/schema/**`.
- This is a private, package-less Nx owner. It has no registry identity,
  workspace package manifest, or release membership.

## Boundaries

- TypeBox `Validator` is the sole validation authority. The adapter snapshots
  its input and does not implement a second validation grammar.
- `RuntimeSchema.fromTypeBox(...)` owns runtime decoding, validation, and
  redaction-shape metadata without changing semantic schema ownership.
- TypeBox 1.4.9 escapes slashes in error paths. A numeric object key and an
  array index can still share a path. Preserve native messages and omit paths.
- The owner has zero private project dependencies and must not import the
  terminal SDK facade.
- Semantic schemas remain with their service, plugin, resource, provider, or
  app owner. This project adapts schemas; it does not own domain meaning.

## Behavior

- `standard` projects the supported Standard Schema protocols;
  `RuntimeSchema.fromTypeBox(...)` adapts runtime-carried values through the
  same TypeBox authority.

## Flow

- A semantic owner supplies a TypeBox schema, this owner snapshots and adapts
  it, and the terminal SDK publishes the appropriate schema face.

## Interfaces

- Private source interface: `src/index.ts`.
- Public assembly is owned by terminal SDK schema faces.
- Nx scheduler identity: `runtime-schema`.
- [habitat.toml](habitat.toml) selects `runtime-schema@1`. The owner check
  covers TypeScript helpers and tests and rejects a package manifest.

## Validation

- `bunx nx run runtime-schema:typecheck`
- `bunx nx run runtime-schema:test`
- `bunx nx run runtime-schema:build`
- `bunx nx run runtime-schema:check`
