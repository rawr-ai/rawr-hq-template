## Context

A Bun selector identifies a table. Nx updates the version inside that
table before it applies package migrations. Habitat verifies each declared
tool and updates exact pins in recognized generated packages.

## Goals / Non-Goals

Keep a single version in the author's catalog and use the same checks for
inline and catalog declarations. Keep the preset's existing array of Bun
workspace patterns. The change does not extend workspace discovery or
rewrite author-owned selectors.

## Decisions

Use [Nx Devkit's public resolver](https://nx.dev/docs/reference/devkit/getDependencyVersionFromPackageJson)
on the current tree. Pass one dependency section at a time. A successful
lookup in `dependencies` must never hide a stale `devDependencies` pin.
Read the staged manifest so a previous install cannot mask an invalid plan.

Use [Bun's catalog form](https://bun.com/docs/pm/catalogs) with the
matching table name, including `catalog:` with `catalog` and
`catalog:build` with `catalogs.build`. Bun aliases its two default tables.
Nx 24.2.1 addresses them separately during migration. Require matching
spellings and reject the same tool in both default tables. Disjoint entries
remain valid.

During setup, add missing tools after validating existing declarations.
Keep exact pins for tools and the example's existing semver check. Nx owns
the root update. Habitat can still update generated children that carry
literal pins.

## Risks / Trade-offs

Bun alone accepts some cross-table spellings that Nx cannot update safely.
The error directs authors to align the selector and table before retrying.
The installed test uses the real Nx planner with catalog references at the
root and literal pins in generated children so changes in Nx behavior are
visible.
